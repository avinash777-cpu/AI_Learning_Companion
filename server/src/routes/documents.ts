import { Router } from 'express'
import { z } from 'zod'
import { env } from '../env'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { chunkArray, embed, vectorLiteral } from '../lib/llm'
import { chunkPages, extractPdfPages } from '../lib/pdf'
import { supabaseAdmin } from '../lib/supabase'
import { assignChunks, extractTopics } from '../lib/topics'
import type { StoredTopic } from '../lib/topics'

export const documentsRouter = Router()

const processSchema = z.object({
  documentId: z.string().uuid(),
})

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
        throw new HttpError(400, 'Could not download the uploaded PDF. Try uploading it again.')
      }

      const arrayBuffer = await file.arrayBuffer()
      const buffer = Buffer.concat([Buffer.from(arrayBuffer)])
      if (buffer.byteLength > env.MAX_PDF_BYTES) {
        throw new HttpError(400, `That PDF is larger than the ${env.MAX_UPLOAD_MB} MB limit.`)
      }

      let pages: Awaited<ReturnType<typeof extractPdfPages>>
      try {
        pages = await extractPdfPages(buffer)
      } catch {
        throw new HttpError(400, 'This PDF could not be read.')
      }
      const fullText = pages.map((page) => page.text).join('\n')
      if (fullText.replace(/\s/g, '').length < 40) {
        throw new HttpError(
          422,
          'This PDF appears to be scanned or has no selectable text. OCR is not supported yet.',
        )
      }

      const chunks = chunkPages(pages)
      if (chunks.length === 0) {
        throw new HttpError(422, 'No readable text chunks were found in this PDF.')
      }

      const topicSpecs = await extractTopics(fullText)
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

      const assignments = await assignChunks(chunks, topics)
      const embeddings = await embed(
        chunks.map((chunk) => chunk.content),
        'passage',
      )

      const chunkRows = chunks.map((chunk, index) => ({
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
      const message = error instanceof Error ? error.message : 'Processing failed.'
      await supabaseAdmin
        .from('documents')
        .update({ status: 'failed', error: message, updated_at: new Date().toISOString() })
        .eq('id', documentId)

      if (error instanceof HttpError) throw error
      throw new HttpError(500, message)
    }
  }),
)
