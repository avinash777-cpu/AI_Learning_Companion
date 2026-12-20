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
import type { ChunkWithTopic } from '../lib/pregen'
import { getPrepStatus, stopPrep } from '../lib/pregen'
import { ensureFlashcardsForTopic } from '../lib/flashcards'

export const documentsRouter = Router()

interface ProcessingToken {
  cancelled: boolean
}

// Tracks in-flight processing requests so a delete can ask them to stop
// before they re-create topics or chunks for a document that no longer exists.
const processingDocs = new Map<string, ProcessingToken>()

function isCancelled(documentId: string): boolean {
  return processingDocs.get(documentId)?.cancelled === true
}

function assertNotCancelled(documentId: string): void {
  if (isCancelled(documentId)) throw new HttpError(409, 'Processing was cancelled.')
}

async function deleteAndCount(
  table: string,
  filter: (query: any) => any,
): Promise<number> {
  const { data, error } = await filter(supabaseAdmin.from(table).delete()).select('id')
  if (error) throw new HttpError(500, error.message)
  return (data ?? []).length
}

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

    const token: ProcessingToken = { cancelled: false }
    processingDocs.set(documentId, token)

    await supabaseAdmin
      .from('documents')
      .update({ status: 'processing', error: null, updated_at: new Date().toISOString() })
      .eq('id', documentId)

    try {
      assertNotCancelled(documentId)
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

      // Allowlist by extension AND magic bytes: the extension must match the
      // detected type, and only .pdf/.pptx names are accepted at all.
      const name = document.name.toLowerCase()
      if (
        (name.endsWith('.pdf') && detectedType !== 'pdf') ||
        (name.endsWith('.pptx') && detectedType !== 'pptx') ||
        (!name.endsWith('.pdf') && !name.endsWith('.pptx'))
      ) {
        throw new HttpError(
          400,
          'Unsupported file. Upload a PDF or PowerPoint (.pptx).',
        )
      }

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

      // Cap characters per chunk before embedding.
      const MAX_CHUNK_CHARS = 2000
      const trimmedChunks = chunks.map((chunk) => ({
        ...chunk,
        content: chunk.content.length > MAX_CHUNK_CHARS
          ? chunk.content.slice(0, MAX_CHUNK_CHARS)
          : chunk.content,
      }))

      // Embeddings do not depend on topics, so start them now and let them run
      // while the topic LLM calls are in flight instead of one after the other.
      const embeddingPromise = embed(
        trimmedChunks.map((chunk) => chunk.content),
        'passage',
      )
      // If another stage fails first, don't leave an unhandled rejection behind.
      embeddingPromise.catch(() => undefined)

      const topicSpecs = await extractTopics(fullText).catch((error) => {
        stageError('topics', error)
      })
      assertNotCancelled(documentId)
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

      let embeddings: number[][]
      try {
        embeddings = await embeddingPromise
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

      const insertGroups = chunkArray(chunkArray(chunkRows, 50), 3)
      for (const group of insertGroups) {
        assertNotCancelled(documentId)
        const results = await Promise.all(
          group.map((batch) => supabaseAdmin.from('chunks').insert(batch)),
        )
        const failed = results.find((result) => result.error)
        if (failed?.error) throw new HttpError(500, failed.error.message)
      }

      assertNotCancelled(documentId)
      await supabaseAdmin
        .from('documents')
        .update({
          status: 'ready',
          page_count: pages.length,
          error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', documentId)

      // Background pre-generation: study notes for each topic so they are
      // available instantly when the learner opens the Learn panel. Non-blocking
      // and capped so it never holds up the upload response.
      const { startPrep } = await import('../lib/pregen')
      const chunksByTopic = new Map<string, ChunkWithTopic[]>()
      for (const chunk of chunkRows) {
        if (!chunk.topic_id) continue
        const list = chunksByTopic.get(chunk.topic_id) ?? []
        list.push(chunk)
        chunksByTopic.set(chunk.topic_id, list)
      }
      void startPrep(userId, documentId, topics.map((t) => t.id), chunksByTopic)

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
    } finally {
      if (processingDocs.get(documentId) === token) processingDocs.delete(documentId)
    }
  }),
)

documentsRouter.get(
  '/:id/prep-status',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const documentId = z.string().uuid().parse(req.params.id)
    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (documentError) throw new HttpError(500, documentError.message)
    // A removed or never-prepared document is not an error: report ready:false.
    if (!document) {
      res.json({ status: 'done', ready: false })
      return
    }
    const status = getPrepStatus(documentId) ?? 'done'
    res.json({ status, ready: status === 'done' })
  }),
)

documentsRouter.post(
  '/:id/flashcards/backfill',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const documentId = z.string().uuid().parse(req.params.id)

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')

    const { data: topicRows, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, document_id')
      .eq('user_id', userId)
      .eq('document_id', documentId)
    if (topicError) throw new HttpError(500, topicError.message)

    let created = 0
    const topicsBackfilled: { topicId: string; created: number; skipped: boolean }[] = []
    const errors: { topicId: string; message: string }[] = []
    for (const topic of (topicRows ?? [])) {
      try {
        const result = await ensureFlashcardsForTopic({
          userId,
          topicId: topic.id,
          documentId: topic.document_id,
        })
        created += result.created
        topicsBackfilled.push({ topicId: topic.id, created: result.created, skipped: result.skipped })
      } catch (flashcardError) {
        const message = flashcardError instanceof Error ? flashcardError.message : String(flashcardError)
        console.error('[backfill] flashcards failed for topic', topic.id, message, flashcardError)
        errors.push({ topicId: topic.id, message })
      }
    }

    res.json({ ok: true, documentId, created, topics: topicsBackfilled, errors })
  }),
)

documentsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const documentId = z.string().uuid().parse(req.params.id)

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id, name, storage_path')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')

    // Ask any in-flight processing run to stop before it re-creates rows.
    const token = processingDocs.get(documentId)
    if (token) token.cancelled = true
    // Stop tracking background preparation for this document.
    stopPrep(documentId)

    const counts: Record<string, number> = {
      attempt_answers: 0,
      attempts: 0,
      questions: 0,
      quizzes: 0,
      topic_notes: 0,
      chunks: 0,
      topics: 0,
      topic_stats: 0,
      chat_messages: 0,
      roadmaps: 0,
      roadmap_steps: 0,
      documents: 0,
      flashcards: 0,
      review_items: 0,
      review_log: 0,
    }

    const { data: topicRows, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id')
      .eq('user_id', userId)
      .eq('document_id', documentId)
    if (topicError) throw new HttpError(500, topicError.message)
    const topicIds = (topicRows ?? []).map((row) => row.id as string)

    const { data: quizRows, error: quizError } = await supabaseAdmin
      .from('quizzes')
      .select('id')
      .eq('user_id', userId)
      .eq('document_id', documentId)
    if (quizError) throw new HttpError(500, quizError.message)
    const quizIds = (quizRows ?? []).map((row) => row.id as string)

    let questionIds: string[] = []
    let attemptIds: string[] = []
    if (quizIds.length > 0) {
      const { data: questionRows, error: questionError } = await supabaseAdmin
        .from('questions')
        .select('id')
        .eq('user_id', userId)
        .in('quiz_id', quizIds)
      if (questionError) throw new HttpError(500, questionError.message)
      questionIds = (questionRows ?? []).map((row) => row.id as string)

      const { data: attemptRows, error: attemptError } = await supabaseAdmin
        .from('attempts')
        .select('id')
        .eq('user_id', userId)
        .in('quiz_id', quizIds)
      if (attemptError) throw new HttpError(500, attemptError.message)
      attemptIds = (attemptRows ?? []).map((row) => row.id as string)
    }

    if (attemptIds.length > 0) {
      counts.attempt_answers = await deleteAndCount('attempt_answers', (query) =>
        query.eq('user_id', userId).in('attempt_id', attemptIds),
      )
    }
    if (questionIds.length > 0) {
      counts.attempt_answers += await deleteAndCount('attempt_answers', (query) =>
        query.eq('user_id', userId).in('question_id', questionIds),
      )
    }
    if (quizIds.length > 0) {
      counts.attempts = await deleteAndCount('attempts', (query) =>
        query.eq('user_id', userId).in('quiz_id', quizIds),
      )
      counts.questions = await deleteAndCount('questions', (query) =>
        query.eq('user_id', userId).in('quiz_id', quizIds),
      )
      counts.quizzes = await deleteAndCount('quizzes', (query) =>
        query.eq('user_id', userId).in('id', quizIds),
      )
    }
    if (topicIds.length > 0) {
      counts.topic_notes += await deleteAndCount('topic_notes', (query) =>
        query.eq('user_id', userId).in('topic_id', topicIds),
      )
      counts.topic_stats = await deleteAndCount('topic_stats', (query) =>
        query.eq('user_id', userId).in('topic_id', topicIds),
      )
    }
    counts.topic_notes += await deleteAndCount('topic_notes', (query) =>
      query.eq('user_id', userId).eq('document_id', documentId),
    )
    counts.flashcards = await deleteAndCount('flashcards', (query) =>
      query.eq('user_id', userId).eq('document_id', documentId),
    )
    counts.review_items = await deleteAndCount('review_items', (query) =>
      query.eq('user_id', userId).eq('document_id', documentId),
    )
    if (topicIds.length > 0) {
      counts.review_log += await deleteAndCount('review_log', (query) =>
        query.eq('user_id', userId).in('topic_id', topicIds),
      )
    }
    counts.chunks = await deleteAndCount('chunks', (query) =>
      query.eq('user_id', userId).eq('document_id', documentId),
    )
    if (topicIds.length > 0) {
      counts.topics = await deleteAndCount('topics', (query) =>
        query.eq('user_id', userId).in('id', topicIds),
      )
    }
    counts.chat_messages = await deleteAndCount('chat_messages', (query) =>
      query.eq('user_id', userId).eq('document_id', documentId),
    )

    // Roadmaps store steps as JSON, so filter steps that point at this
    // document's topics and drop any roadmap that becomes empty.
    const { data: roadmapRows, error: roadmapError } = await supabaseAdmin
      .from('roadmaps')
      .select('id, document_id, steps')
      .eq('user_id', userId)
    if (roadmapError) throw new HttpError(500, roadmapError.message)

    const topicIdSet = new Set(topicIds)
    for (const roadmap of (roadmapRows ?? []) as {
      id: string
      document_id: string | null
      steps: { topicId?: string | null }[] | null
    }[]) {
      const steps = Array.isArray(roadmap.steps) ? roadmap.steps : []
      const remaining = steps.filter(
        (step) => !step?.topicId || !topicIdSet.has(step.topicId),
      )
      const removedSteps = steps.length - remaining.length
      if (roadmap.document_id === documentId || remaining.length === 0) {
        const { error } = await supabaseAdmin
          .from('roadmaps')
          .delete()
          .eq('id', roadmap.id)
          .eq('user_id', userId)
        if (error) throw new HttpError(500, error.message)
        counts.roadmaps += 1
        counts.roadmap_steps += removedSteps
      } else if (removedSteps > 0) {
        const { error } = await supabaseAdmin
          .from('roadmaps')
          .update({ steps: remaining })
          .eq('id', roadmap.id)
          .eq('user_id', userId)
        if (error) throw new HttpError(500, error.message)
        counts.roadmap_steps += removedSteps
      }
    }

    // Exam plans: remove plans that reference only this document (and their
    // attempts/answers); strip the document from mixed plans. Also drop topic
    // ids that belonged to the removed document.
    const { data: planRows, error: planRowsError } = await supabaseAdmin
      .from('exam_plans')
      .select('id, document_ids, topic_ids')
      .eq('user_id', userId)
    if (planRowsError) throw new HttpError(500, planRowsError.message)

    for (const plan of (planRows ?? []) as {
      id: string
      document_ids: string[] | null
      topic_ids: string[] | null
    }[]) {
      const planDocs = Array.isArray(plan.document_ids) ? plan.document_ids : []
      const planTopics = Array.isArray(plan.topic_ids) ? plan.topic_ids : []
      const onlyThisDoc = planDocs.length === 1 && planDocs[0] === documentId
      const remainingDocs = planDocs.filter((id) => id !== documentId)
      const remainingTopics = planTopics.filter((id) => !topicIdSet.has(id))

      if (onlyThisDoc) {
        // Delete answers then attempts then the plan.
        const { data: attemptRows } = await supabaseAdmin
          .from('exam_attempts')
          .select('id')
          .eq('plan_id', plan.id)
          .eq('user_id', userId)
        const attemptIds = (attemptRows ?? []).map((a) => a.id)
        if (attemptIds.length > 0) {
          counts.attempt_answers += await deleteAndCount('exam_answers', (query) =>
            query.eq('user_id', userId).in('attempt_id', attemptIds),
          )
          counts.attempts += await deleteAndCount('exam_attempts', (query) =>
            query.eq('user_id', userId).in('id', attemptIds),
          )
        }
        const { error } = await supabaseAdmin
          .from('exam_plans')
          .delete()
          .eq('id', plan.id)
          .eq('user_id', userId)
        if (error) throw new HttpError(500, error.message)
        counts.exam_plans = (counts.exam_plans ?? 0) + 1
      } else if (remainingDocs.length !== planDocs.length || remainingTopics.length !== planTopics.length) {
        const { error } = await supabaseAdmin
          .from('exam_plans')
          .update({ document_ids: remainingDocs, topic_ids: remainingTopics })
          .eq('id', plan.id)
          .eq('user_id', userId)
        if (error) throw new HttpError(500, error.message)
        counts.exam_plans = (counts.exam_plans ?? 0) + 1
      }
    }
    counts.exam_plans = counts.exam_plans ?? 0

    const { error: deleteError } = await supabaseAdmin
      .from('documents')
      .delete()
      .eq('id', documentId)
      .eq('user_id', userId)
    if (deleteError) throw new HttpError(500, deleteError.message)
    counts.documents = 1

    let storageRemoved = false
    try {
      const { error: storageError } = await supabaseAdmin.storage
        .from('documents')
        .remove([document.storage_path])
      if (storageError) {
        console.error('[documents] storage cleanup failed:', storageError.message)
      } else {
        storageRemoved = true
      }
    } catch (storageError) {
      console.error('[documents] storage cleanup failed:', storageError)
    }

    res.json({
      ok: true,
      removed: document.name,
      cleaned: counts,
      storageRemoved,
    })
  }),
)
