import type { NotesContent } from './notes-gen'
import { generateNotes, sourcePagesOf } from './notes-gen'
import { HttpError } from './http'
import { supabaseAdmin } from './supabase'

const MAX_FLASHCARDS_PER_TOPIC = 12

export interface DerivedFlashcard {
  front: string
  back: string
  sourceKind: string
  sourcePage: number | null
}

export function deriveFlashcards(content: NotesContent): DerivedFlashcard[] {
  const cards: DerivedFlashcard[] = []

  for (const definition of content.definitions) {
    cards.push({
      front: definition.term.trim(),
      back: definition.meaning.trim(),
      sourceKind: 'definition',
      sourcePage: null,
    })
  }

  for (const point of content.key_points) {
    const text = point.trim()
    if (!text) continue
    cards.push({
      front: text,
      back: text,
      sourceKind: 'key_point',
      sourcePage: null,
    })
  }

  for (const mistake of content.common_mistakes) {
    const text = mistake.trim()
    if (!text) continue
    cards.push({
      front: 'What is a common mistake here?',
      back: text,
      sourceKind: 'common_mistake',
      sourcePage: null,
    })
  }

  for (const recap of content.quick_recap) {
    const text = recap.trim()
    if (!text) continue
    cards.push({
      front: 'Quick recap: ' + text,
      back: text,
      sourceKind: 'quick_recap',
      sourcePage: null,
    })
  }

  // Deduplicate by front text, preserving order.
  const seen = new Set<string>()
  const unique: DerivedFlashcard[] = []
  for (const card of cards) {
    const key = card.front.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(card)
  }

  return unique.slice(0, MAX_FLASHCARDS_PER_TOPIC)
}

export async function generateFlashcardsForTopic({
  userId,
  topicId,
  documentId,
}: {
  userId: string
  topicId: string
  documentId: string
}): Promise<{ created: number; cards: DerivedFlashcard[] }> {
  const { data: note, error: noteError } = await supabaseAdmin
    .from('topic_notes')
    .select('content, document_id')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()
  if (noteError) throw noteError

  let content: NotesContent
  if (!note) {
    const { data: topic } = await supabaseAdmin
      .from('topics')
      .select('id, name, document_id')
      .eq('id', topicId)
      .eq('user_id', userId)
      .maybeSingle()
    if (!topic) throw new HttpError(404, 'Topic not found.')
    const { data: document } = await supabaseAdmin
      .from('documents')
      .select('name')
      .eq('id', topic.document_id)
      .eq('user_id', userId)
      .maybeSingle()
    if (!document) throw new HttpError(404, 'Document not found.')

    // Generate notes first (existing path), then derive flashcards from them.
    const { data: chunks, error: chunksError } = await supabaseAdmin
      .from('chunks')
      .select('content, page_start, page_end')
      .eq('document_id', topic.document_id)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(80)
    if (chunksError) throw chunksError
    if ((chunks ?? []).length === 0) return { created: 0, cards: [] }

    const generated = await generateNotes({
      topicName: topic.name,
      documentName: document.name,
      chunks: (chunks ?? []).map((c) => ({ content: c.content, page_start: c.page_start, page_end: c.page_end })),
    })

    const sourcePages = sourcePagesOf(generated, (chunks ?? []).map((c) => ({ content: c.content, page_start: c.page_start, page_end: c.page_end })))

    const { data: saved, error: saveError } = await supabaseAdmin
      .from('topic_notes')
      .upsert(
        {
          user_id: userId,
          topic_id: topic.id,
          document_id: topic.document_id,
          content: generated,
          source_pages: sourcePages,
        },
        { onConflict: 'user_id,topic_id' },
      )
      .select('content')
      .single()
    if (saveError || !saved) throw new HttpError(500, saveError?.message ?? 'Could not save notes.')
    content = saved.content as NotesContent
  } else {
    content = note.content as NotesContent
  }

  const cards = deriveFlashcards(content)
  if (cards.length === 0) return { created: 0, cards: [] }

  // Remove any existing flashcards/review items for this topic so regeneration is idempotent.
  await supabaseAdmin.from('flashcards').delete().eq('user_id', userId).eq('topic_id', topicId)
  await supabaseAdmin
    .from('review_items')
    .delete()
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .eq('kind', 'flashcard')

  const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const saved = await supabaseAdmin
    .from('flashcards')
    .insert(
      cards.map((card) => ({
        user_id: userId,
        topic_id: topicId,
        document_id: documentId,
        front: card.front,
        back: card.back,
        source_page: card.sourcePage,
        source_kind: card.sourceKind,
      })),
    )
    .select('id, front')
  if (saved.error) throw saved.error

  const flashcardRows = (saved.data ?? []) as { id: string; front: string }[]

  await supabaseAdmin.from('review_items').insert(
    flashcardRows.map((card) => ({
      user_id: userId,
      topic_id: topicId,
      document_id: documentId,
      flashcard_id: card.id,
      question_id: null,
      kind: 'flashcard',
      ease: 2.5,
      interval_days: 0,
      repetitions: 0,
      lapses: 0,
      due_at: dueTomorrow,
      last_rating: null,
      last_reviewed_at: null,
    })),
  )

  return { created: flashcardRows.length, cards }
}

/**
 * Create flashcards and initial review items for a topic from its existing
 * notes (no extra LLM call). Idempotent: if flashcards already exist for the
 * topic they are left untouched so review progress is never wiped. New cards
 * are due after 1 day by the scheduler.
 */
export async function ensureFlashcardsForTopic({
  userId,
  topicId,
  documentId,
}: {
  userId: string
  topicId: string
  documentId: string
}): Promise<{ created: number; skipped: boolean }> {
  const { data: note, error: noteError } = await supabaseAdmin
    .from('topic_notes')
    .select('content')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()
  if (noteError) throw noteError
  if (!note) return { created: 0, skipped: true }

  const { data: existing } = await supabaseAdmin
    .from('flashcards')
    .select('id')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .limit(1)
  if ((existing ?? []).length > 0) return { created: 0, skipped: true }

  const content = note.content as NotesContent
  const cards = deriveFlashcards(content)
  if (cards.length === 0) return { created: 0, skipped: false }

  const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const saved = await supabaseAdmin
    .from('flashcards')
    .insert(
      cards.map((card) => ({
        user_id: userId,
        topic_id: topicId,
        document_id: documentId,
        front: card.front,
        back: card.back,
        source_page: card.sourcePage,
        source_kind: card.sourceKind,
      })),
    )
    .select('id, front')
  if (saved.error) throw saved.error

  const flashcardRows = (saved.data ?? []) as { id: string; front: string }[]

  await supabaseAdmin.from('review_items').insert(
    flashcardRows.map((card) => ({
      user_id: userId,
      topic_id: topicId,
      document_id: documentId,
      flashcard_id: card.id,
      question_id: null,
      kind: 'flashcard',
      ease: 2.5,
      interval_days: 0,
      repetitions: 0,
      lapses: 0,
      due_at: dueTomorrow,
      last_rating: null,
      last_reviewed_at: null,
    })),
  )

  return { created: flashcardRows.length, skipped: false }
}
