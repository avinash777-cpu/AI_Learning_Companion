import { Router } from 'express'
import { z } from 'zod'
import { env } from '../env'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { chunkArray, embed, vectorLiteral } from '../lib/llm'
import { chunkPages, extractPdfPages, type PdfPage } from '../lib/pdf'
import { detectDocumentType, extractPptxSlides, isPptxZip } from '../lib/pptx'
import { supabaseAdmin } from '../lib/supabase'
import { assignChunks, extractTopics } from '../lib/topics'
import type { StoredTopic } from '../lib/topics'

export const documentsRouter = Router()

const processSchema = z.object({
  documentId: z.string().uuid(),
})

const STAGE_MESSAGES: Record<string, string> = {
  pdf_parse: 'We could not read the text in this PDF. Try a different file.',
  pptx_parse: 'We could not read the slides in this presentation. Try re-saving it as .pptx.',
  topics: 'We could not analyse this document to find its topics. Please try again.',
  assign_chunks: 'We could not organise this document into topics. Please try again.',
  embedding: 'We could not index this document for search. Please try again.',
}

function stageError(stage: string, error: unknown): never {
  const err = error as Error | undefined
  const msg = err?.message ?? String(error ?? 'unknown error')
  const stackLines = err?.stack ? err.stack.split('\n').slice(1, 6).join(' | ') : ''
  console.error(
    `[documents] failed at stage="${stage}": ${msg}` +
      (stackLines ? ` | stack: ${stackLines}` : ''),
  )
  throw new HttpError(500, STAGE_MESSAGES[stage] ?? 'We could not process this file.')
}

documentsRouter.post(
  '/process',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId } = processSchema.parse(req.body)

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('*')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()

    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')

    await supabaseAdmin
      .from('documents')
      .update({ status: 'processing', error: null, updated_at: new Date().toISOString() })
      .eq('id', documentId)

    try {
      await supabaseAdmin.from('chunks').delete().eq('document_id', documentId)
      await supabaseAdmin.from('topics').delete().eq('document_id', documentId)

      const { data: file, error: downloadError } = await supabaseAdmin.storage
        .from('documents')
        .download(document.storage_path)
      if (downloadError || !file) {
        throw new HttpError(400, 'Could not download the uploaded file. Try uploading it again.')
      }

      const arrayBuffer = await file.arrayBuffer()
      const buffer = Buffer.concat([Buffer.from(arrayBuffer)])
      if (buffer.byteLength > env.MAX_PDF_BYTES) {
        throw new HttpError(400, `That file is larger than the ${env.MAX_UPLOAD_MB} MB limit.`)
      }

      const docTypeFromName = document.name.toLowerCase().endsWith('.pptx') ? 'pptx' : 'pdf'
      const detectedType = detectDocumentType(buffer)

      let pages: PdfPage[]

      if (detectedType === 'ppt') {
        throw new HttpError(
          400,
          'Old .ppt files are not supported. Save as .pptx and upload again.',
        )
      }

      if (detectedType === 'pdf') {
        try {
          pages = await extractPdfPages(Buffer.from(buffer))
        } catch (error) {
          stageError('pdf_parse', error)
        }
      } else if (detectedType === 'pptx' || (detectedType === null && docTypeFromName === 'pptx')) {
        const confirmed = await isPptxZip(buffer)
        if (!confirmed) {
          throw new HttpError(
            400,
            'Unsupported file. Upload a PDF or PowerPoint (.pptx).',
          )
        }
        try {
          pages = await extractPptxSlides(Buffer.from(buffer))
        } catch (error) {
          if (error instanceof Error && error.message.includes('no selectable text')) {
            throw new HttpError(422, error.message)
          }
          stageError('pptx_parse', error)
        }
      } else {
        throw new HttpError(
          400,
          'Unsupported file. Upload a PDF or PowerPoint (.pptx).',
        )
      }

      const fullText = pages.map((page) => page.text).join('\n')
      if (fullText.replace(/\s/g, '').length < 40) {
        const isPresentation = detectedType === 'pptx' || docTypeFromName === 'pptx'
        throw new HttpError(
          422,
          isPresentation
            ? 'This presentation has no selectable text (images only).'
            : 'This PDF has no selectable text (it looks scanned).',
        )
      }

      const chunks = chunkPages(pages)
      if (chunks.length === 0) {
        throw new HttpError(422, 'No readable text chunks were found in this file.')
      }

      const topicSpecs = await extractTopics(fullText).catch((error) => {
        stageError('topics', error)
      })
      const { data: insertedTopics, error: topicError } = await supabaseAdmin
        .from('topics')
        .insert(
          topicSpecs.map((topic) => ({
            user_id: userId,
            document_id: documentId,
            name: topic.name,
            summary: topic.summary,
          })),
        )
        .select('*')
      if (topicError) throw new HttpError(500, topicError.message)

      const topics = (insertedTopics ?? []) as StoredTopic[]
      if (topics.length === 0) throw new HttpError(502, 'Could not save extracted topics.')

      const assignments = await assignChunks(chunks, topics).catch((error) => {
        stageError('assign_chunks', error)
      })

      // Cap characters per chunk and retry embedding with smaller batches on failure
      const MAX_CHUNK_CHARS = 2000
      const trimmedChunks = chunks.map((chunk) => ({
        ...chunk,
        content: chunk.content.length > MAX_CHUNK_CHARS
          ? chunk.content.slice(0, MAX_CHUNK_CHARS)
          : chunk.content,
      }))

      let embeddings: number[][]
      try {
        embeddings = await embed(
          trimmedChunks.map((chunk) => chunk.content),
          'passage',
        )
      } catch (error) {
        stageError('embedding', error)
      }

      const chunkRows = trimmedChunks.map((chunk, index) => ({
        user_id: userId,
        document_id: documentId,
        topic_id: assignments[index] ?? null,
        content: chunk.content,
        page_start: chunk.page_start,
        page_end: chunk.page_end,
        chunk_index: index,
        embedding: vectorLiteral(embeddings[index]),
      }))

      for (const batch of chunkArray(chunkRows, 50)) {
        const { error: chunkError } = await supabaseAdmin.from('chunks').insert(batch)
        if (chunkError) throw new HttpError(500, chunkError.message)
      }

      await supabaseAdmin
        .from('documents')
        .update({
          status: 'ready',
          page_count: pages.length,
          error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', documentId)

      res.json({ ok: true, topics: topics.length, chunks: chunks.length })
    } catch (error) {
      // Orphan cleanup: remove any chunks/topics already created for this document
      try {
        await supabaseAdmin.from('chunks').delete().eq('document_id', documentId)
        await supabaseAdmin.from('topics').delete().eq('document_id', documentId)
      } catch {
        // Best-effort cleanup; don't mask the original error
      }

      const err = error as Error | undefined
      const userMessage =
        err?.message?.startsWith('failed at:') ||
        err instanceof HttpError
          ? err.message
          : 'Processing failed.'

      console.error(
        `[documents] document ${documentId} failed: ${err?.message ?? String(error)}` +
          (err?.stack ? ` | ${err.stack.split('\n').slice(1, 6).join(' | ')}` : ''),
      )

      await supabaseAdmin
        .from('documents')
        .update({ status: 'failed', error: userMessage, updated_at: new Date().toISOString() })
        .eq('id', documentId)

      if (error instanceof HttpError) throw error
      throw new HttpError(500, userMessage)
    }
  }),
)
