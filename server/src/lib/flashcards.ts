import type { NotesContent } from './notes-gen'
import { generateNotes, sourcePagesOf } from './notes-gen'
import { HttpError } from './http'
import { supabaseAdmin } from './supabase'

const MAX_FLASHCARDS_PER_TOPIC = 12
const MIN_SIDE_LENGTH = 8
const SENTENCE_END = /[.!?]$/

export type FlashcardSourceKind = 'definition' | 'key_point' | 'common_mistake' | 'quick_recap'

export interface DerivedFlashcard {
  front: string
  back: string
  sourceKind: FlashcardSourceKind
  sourcePage: number | null
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function endsSentence(text: string): boolean {
  return SENTENCE_END.test(text.trim())
}

function isAcceptableSide(text: string): boolean {
  const t = normalize(text)
  return t.length >= MIN_SIDE_LENGTH && endsSentence(t)
}

function sidesAreIdentical(a: string, b: string): boolean {
  return normalize(a).toLowerCase() === normalize(b).toLowerCase()
}

const STARTER_WORDS = /^(what|why|how|who|when|where|which|is|are|do|does|did|can|could|should|would|will)\b/i

function questionFromPoint(text: string): string {
  const t = normalize(text)
  if (t.endsWith('?')) return t
  if (STARTER_WORDS.test(t)) return t
  const withoutArticle = t.replace(/^(the|a|an)\s+/i, '')
  const subject = withoutArticle.match(/^(.+?)\s+(is|are|was|were)\b/)
  if (subject) {
    const lead = subject[1].replace(/^(the|a|an)\s+/i, '')
    return 'What is the ' + lead.charAt(0).toLowerCase() + lead.slice(1) + '?'
  }
  return 'What is the ' + withoutArticle.charAt(0).toLowerCase() + withoutArticle.slice(1) + (t.endsWith('.') ? '' : '.')
}

function mistakeFront(text: string): string {
  const t = normalize(text)
  const lead = t.length > 60 ? t.slice(0, 60).replace(/\s+$/, '') : t
  return 'Common mistake: what is wrong with ' + lead.charAt(0).toLowerCase() + lead.slice(1) + '?'
}

const STOPWORDS = new Set([
  'the','and','for','with','from','this','that','have','has','had','are','was','were','been',
  'will','would','could','should','can','may','might','into','over','under','after','before',
  'between','more','most','other','some','such','only','own','same','than','then','just','also',
  'very','not','on','in','at','to','a','an','of','or','but','by','as','it','its','you','your',
  'we','our','they','their','he','she','his','her','i','me','my','be',
])

function clozeFor(sentence: string): { front: string; back: string } | null {
  const t = normalize(sentence)
  if (!t) return null
  const words = t.match(/[A-Za-z]{4,}/g) ?? []
  const candidates = words.filter((w) => !STOPWORDS.has(w.toLowerCase()))
  if (candidates.length === 0) return null
  const byLen = [...candidates].sort((a, b) => b.length - a.length)
  const term = byLen.find((w) => /[A-Z]/.test(w[0])) ?? byLen[0]
  const idx = t.indexOf(term)
  if (idx < 0) return null
  const front = t.slice(0, idx) + '_____' + t.slice(idx + term.length)
  const back = t.slice(0, idx) + '**' + term + '**' + t.slice(idx + term.length)
  return { front, back }
}

export function deriveFlashcards(content: NotesContent): DerivedFlashcard[] {
  const cards: DerivedFlashcard[] = []

  for (const definition of content.definitions) {
    const term = normalize(definition.term)
    const meaning = normalize(definition.meaning)
    const front = 'What is ' + term.charAt(0).toLowerCase() + term.slice(1) + '?'
    const back = meaning
    if (isAcceptableSide(front) && isAcceptableSide(back) && !sidesAreIdentical(front, back)) {
      cards.push({
        front,
        back,
        sourceKind: 'definition',
        sourcePage: (definition as { source_page?: number }).source_page ?? null,
      })
    }
  }

  for (const point of content.key_points) {
    const text = normalize(point)
    if (!text) continue
    const front = questionFromPoint(text)
    const back = text
    if (isAcceptableSide(front) && isAcceptableSide(back) && !sidesAreIdentical(front, back)) {
      cards.push({ front, back, sourceKind: 'key_point', sourcePage: null })
    }
  }

  for (const mistake of content.common_mistakes) {
    const text = normalize(mistake)
    if (!text) continue
    const front = mistakeFront(text)
    const back = text
    if (isAcceptableSide(front) && isAcceptableSide(back) && !sidesAreIdentical(front, back)) {
      cards.push({ front, back, sourceKind: 'common_mistake', sourcePage: null })
    }
  }

  for (const recap of content.quick_recap) {
    const text = normalize(recap)
    if (!text) continue
    const cloze = clozeFor(text)
    if (!cloze) continue
    if (isAcceptableSide(cloze.front) && isAcceptableSide(cloze.back) && !sidesAreIdentical(cloze.front, cloze.back)) {
      cards.push({ front: cloze.front, back: cloze.back, sourceKind: 'quick_recap', sourcePage: null })
    }
  }

  // Deduplicate by normalized front, preserving order.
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

async function loadNoteOrGenerate({
  userId,
  topicId,
}: {
  userId: string
  topicId: string
}): Promise<NotesContent> {
  const { data: note, error: noteError } = await supabaseAdmin
    .from('topic_notes')
    .select('content')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()
  if (noteError) throw noteError

  if (note) return note.content as NotesContent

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

  const { data: chunks, error: chunksError } = await supabaseAdmin
    .from('chunks')
    .select('content, page_start, page_end')
    .eq('document_id', topic.document_id)
    .eq('user_id', userId)
    .order('chunk_index', { ascending: true })
    .limit(80)
  if (chunksError) throw chunksError
  if ((chunks ?? []).length === 0) throw new HttpError(422, 'No content is available for this topic yet.')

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
  return saved.content as NotesContent
}

function alreadyHasFront(rows: { front: string }[], front: string): boolean {
  const key = front.toLowerCase().trim()
  return rows.some((row) => row.front.toLowerCase().trim() === key)
}

async function insertCardsAndReviewItems({
  userId,
  topicId,
  documentId,
  cards,
  dueAt,
}: {
  userId: string
  topicId: string
  documentId: string
  cards: DerivedFlashcard[]
  dueAt: string
}): Promise<{ id: string; front: string }[]> {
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
      due_at: dueAt,
      last_rating: null,
      last_reviewed_at: null,
    })),
  )

  return flashcardRows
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
  const content = await loadNoteOrGenerate({ userId, topicId })
  const cards = deriveFlashcards(content)
  if (cards.length === 0) return { created: 0, cards: [] }

  // Full regeneration: wipe existing flashcards and review items for the topic so
  // the regenerated set is authoritative. Progress on replaced cards is reset.
  await supabaseAdmin.from('flashcards').delete().eq('user_id', userId).eq('topic_id', topicId)
  await supabaseAdmin
    .from('review_items')
    .delete()
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .eq('kind', 'flashcard')

  const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const flashcardRows = await insertCardsAndReviewItems({
    userId, topicId, documentId, cards, dueAt: dueTomorrow,
  })
  return { created: flashcardRows.length, cards }
}

/**
 * Create or repair flashcards and initial review items for a topic from its
 * existing notes (no extra LLM call).
 *
 * Repair: existing rows whose front or back is empty, shorter than 8 chars,
 * identical on both sides, or cut mid-sentence are deleted and replaced.
 * Valid existing rows are kept (review progress is preserved). Newly derived
 * cards that duplicate a kept row are skipped. Capped at 12 cards per topic.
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

  const content = note.content as NotesContent
  const cards = deriveFlashcards(content)

  const { data: existing } = await supabaseAdmin
    .from('flashcards')
    .select('id, front, back')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
  const existingRows = (existing ?? []) as { id: string; front: string; back: string }[]

  const validExisting = existingRows.filter(
    (row) => isAcceptableSide(row.front) && isAcceptableSide(row.back) && !sidesAreIdentical(row.front, row.back),
  )
  const invalidExisting = existingRows.filter(
    (row) => !validExisting.some((kept) => kept.id === row.id),
  )
  for (const row of invalidExisting) {
    await supabaseAdmin.from('flashcards').delete().eq('id', row.id)
  }

  const slots = Math.max(0, MAX_FLASHCARDS_PER_TOPIC - validExisting.length)
  const newCards = cards.filter((card) => !alreadyHasFront(validExisting, card.front)).slice(0, slots)

  if (newCards.length === 0) return { created: 0, skipped: false }

  const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const flashcardRows = await insertCardsAndReviewItems({
    userId, topicId, documentId, cards: newCards, dueAt: dueTomorrow,
  })
  return { created: flashcardRows.length, skipped: false }
}
