import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { generateNotes, notesSchema, sourcePagesOf } from '../lib/notes-gen'
import type { NotesChunk, NotesContent } from '../lib/notes-gen'
import { supabaseAdmin } from '../lib/supabase'
import { computeLevelSnapshots } from '../lib/levels-data'
import { ensureFlashcardsForTopic, generateFlashcardsForTopic } from '../lib/flashcards'

export const topicsRouter = Router()

interface TopicRow {
  id: string
  name: string
  document_id: string
}

interface DocumentRow {
  id: string
  name: string
  status: string
}

interface NoteRow {
  id: string
  topic_id: string
  document_id: string
  content: NotesContent
  source_pages: number[] | null
  read_at: string | null
  created_at: string
}

interface ChunkRow {
  content: string
  page_start: number | null
  page_end: number | null
}

function serializeNote(row: NoteRow) {
  return {
    id: row.id,
    topic_id: row.topic_id,
    document_id: row.document_id,
    content: row.content,
    source_pages: row.source_pages ?? [],
    read_at: row.read_at,
    created_at: row.created_at,
  }
}

function simpleVariant(content: unknown): NotesContent | null {
  if (!content || typeof content !== 'object') return null
  const candidate = (content as { simple?: unknown }).simple
  if (!candidate || typeof candidate !== 'object') return null
  const parsed = notesSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

function normalVariant(content: unknown): NotesContent {
  const { simple: _simple, ...rest } = (content ?? {}) as Record<string, unknown>
  const parsed = notesSchema.safeParse(rest)
  return parsed.success ? parsed.data : (rest as NotesContent)
}

async function loadTopic(userId: string, topicId: string): Promise<TopicRow> {
  const { data: topic, error } = await supabaseAdmin
    .from('topics')
    .select('id, name, document_id')
    .eq('id', topicId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new HttpError(500, error.message)
  if (!topic) throw new HttpError(404, 'Topic not found.')
  return topic as TopicRow
}

async function loadDocument(userId: string, documentId: string): Promise<DocumentRow> {
  const { data: document, error } = await supabaseAdmin
    .from('documents')
    .select('id, name, status')
    .eq('id', documentId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new HttpError(500, error.message)
  if (!document) throw new HttpError(404, 'Document not found.')
  return document as DocumentRow
}

async function loadChunks(userId: string, topic: TopicRow): Promise<NotesChunk[]> {
  const base = () =>
    supabaseAdmin
      .from('chunks')
      .select('content, page_start, page_end')
      .eq('document_id', topic.document_id)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(80)

  const { data: linked, error } = await base().eq('topic_id', topic.id)
  if (error) throw new HttpError(500, error.message)

  if (linked && linked.length > 0) return linked as ChunkRow[]

  const { data: fallback, error: fallbackError } = await base()
  if (fallbackError) throw new HttpError(500, fallbackError.message)
  return (fallback ?? []) as ChunkRow[]
}

async function findNote(userId: string, topicId: string): Promise<NoteRow | null> {
  const { data, error } = await supabaseAdmin
    .from('topic_notes')
    .select('*')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()
  if (error) throw new HttpError(500, error.message)
  return (data as NoteRow | null) ?? null
}

topicsRouter.get(
  '/levels',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const documentId =
      typeof req.query.documentId === 'string'
        ? z.string().uuid().parse(req.query.documentId)
        : null
    const levels = await computeLevelSnapshots(userId, documentId)
    res.json({ levels })
  }),
)

topicsRouter.get(
  '/:topicId/notes',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const topicId = z.string().uuid().parse(req.params.topicId)
    await loadTopic(userId, topicId)

    const note = await findNote(userId, topicId)
    if (!note) {
      // No cached or prepared notes yet is not an error.
      res.json({ notes: null })
      return
    }

    // Derive flashcards from cached notes on fetch (no extra LLM call). Idempotent:
    // existing flashcards/review items are never wiped.
    void ensureFlashcardsForTopic({
      userId,
      topicId,
      documentId: note.document_id,
    }).catch((flashcardError) => {
      console.error('[topics] flashcards failed on notes fetch for topic', topicId, flashcardError)
    })

    if (req.query.style === 'simple') {
      const variant = simpleVariant(note.content)
      if (!variant) {
        res.json({ notes: { ...serializeNote(note), content: null } })
        return
      }
      res.json({ notes: { ...serializeNote(note), content: variant } })
      return
    }

    res.json({ notes: serializeNote(note) })
  }),
)

topicsRouter.post(
  '/:topicId/notes',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const topicId = z.string().uuid().parse(req.params.topicId)
    const refresh = req.query.refresh === '1'
    const simple = req.query.style === 'simple'

    const topic = await loadTopic(userId, topicId)
    const cached = await findNote(userId, topicId)

    if (simple) {
      const variant = cached ? simpleVariant(cached.content) : null
      if (variant && !refresh) {
        res.json({ notes: { ...serializeNote(cached as NoteRow), content: variant }, cached: true })
        return
      }
    } else if (cached && !refresh) {
      res.json({ notes: serializeNote(cached), cached: true })
      return
    }

    const document = await loadDocument(userId, topic.document_id)
    if (document.status !== 'ready') {
      throw new HttpError(409, 'This document is still processing.')
    }

    const chunks = await loadChunks(userId, topic)
    if (chunks.length === 0) {
      throw new HttpError(422, 'No content is available for this topic yet.')
    }

    const generated = await generateNotes({
      topicName: topic.name,
      documentName: document.name,
      chunks,
      simple,
    })

    let content: NotesContent
    if (simple) {
      const base = cached ? normalVariant(cached.content) : generated
      content = { ...base, simple: generated } as NotesContent
    } else {
      const existingSimple = cached ? simpleVariant(cached.content) : null
      content = (existingSimple ? { ...generated, simple: existingSimple } : generated) as NotesContent
    }

    const sourcePages = sourcePagesOf(generated, chunks)

    const { data: saved, error: saveError } = await supabaseAdmin
      .from('topic_notes')
      .upsert(
        {
          user_id: userId,
          topic_id: topic.id,
          document_id: topic.document_id,
          content,
          source_pages: sourcePages,
        },
        { onConflict: 'user_id,topic_id' },
      )
      .select('*')
      .single()
    if (saveError || !saved) {
      throw new HttpError(500, saveError?.message ?? 'Could not save notes.')
    }

    // Derive flashcards from the saved notes (no extra LLM call). Best-effort so a
    // flashcard failure never fails notes generation.
    void ensureFlashcardsForTopic({
      userId,
      topicId: topic.id,
      documentId: topic.document_id,
    }).catch((flashcardError) => {
      console.error('[topics] flashcards failed for topic', topic.id, flashcardError)
    })

    res.json({
      notes: simple
        ? { ...serializeNote(saved as NoteRow), content: generated }
        : serializeNote(saved as NoteRow),
      cached: false,
    })
  }),
)

topicsRouter.post(
  '/:topicId/notes/read',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const topicId = z.string().uuid().parse(req.params.topicId)
    const topic = await loadTopic(userId, topicId)

    const { data: updated, error } = await supabaseAdmin
      .from('topic_notes')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('topic_id', topicId)
      .select('read_at')
      .maybeSingle()
    if (error) throw new HttpError(500, error.message)
    if (!updated) throw new HttpError(404, 'Generate notes for this topic first.')

    // Derive flashcards from the notes now that they are marked read. Best-effort.
    void ensureFlashcardsForTopic({
      userId,
      topicId: topic.id,
      documentId: topic.document_id,
    }).catch((flashcardError) => {
      console.error('[topics] flashcards failed on read for topic', topic.id, flashcardError)
    })

    res.json({ read_at: updated.read_at as string })
  }),
)

topicsRouter.post(
  '/:topicId/flashcards/generate',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const topicId = z.string().uuid().parse(req.params.topicId)

    const { data: topic, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, document_id')
      .eq('id', topicId)
      .eq('user_id', userId)
      .maybeSingle()
    if (topicError) throw new HttpError(500, topicError.message)
    if (!topic) throw new HttpError(404, 'Topic not found.')

    const result = await generateFlashcardsForTopic({
      userId,
      topicId,
      documentId: topic.document_id,
    })

    res.json({ created: result.created, topicId })
  }),
)
