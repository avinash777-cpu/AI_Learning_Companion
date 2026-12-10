import { supabaseAdmin } from './supabase'
import { generateNotes } from './notes-gen'
import { generateQuestions } from './quiz-gen'
import { ensureFlashcardsForTopic } from './flashcards'
import type { Level } from './levels'

// In-memory status of background preparation per document.
// 'preparing' | 'done' | 'error'
const prepStatus = new Map<string, 'preparing' | 'done' | 'error'>()
const prepJobs = new Map<string, Promise<void>>()

export function getPrepStatus(documentId: string): 'preparing' | 'done' | 'error' | null {
  return prepStatus.get(documentId) ?? null
}

export function stopPrep(documentId: string): void {
  prepStatus.delete(documentId)
  prepJobs.delete(documentId)
}

async function worker<T>(items: T[], fn: (item: T) => Promise<void>, concurrency: number): Promise<void> {
  let index = 0
  const run = async (): Promise<void> => {
    for (;;) {
      const i = index++
      if (i >= items.length) return
      await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => run()))
}

const MAX_TOPICS = 12
const CONCURRENCY = 2
const MAX_LLM_CALLS_PER_DOC = 30

interface ChunkWithTopic {
  content: string
  page_start: number | null
  page_end: number | null
  topic_id: string | null
}

export type { ChunkWithTopic }

/**
 * Starts a non-blocking background job that generates study notes and a bank
 * of quiz questions for each topic of a freshly-processed document, so both
 * are available instantly when the learner opens the Learn/Quiz panels.
 * Skipped if the document is removed before it finishes. Capped at
 * MAX_TOPICS topics and CONCURRENCY parallel generations; stops after
 * MAX_LLM_CALLS_PER_DOC LLM calls.
 */
export function startPrep(
  userId: string,
  documentId: string,
  topicIds: string[],
  chunksByTopic: Map<string, ChunkWithTopic[]>,
): Promise<void> {
  if (prepJobs.has(documentId)) return prepJobs.get(documentId)!

  prepStatus.set(documentId, 'preparing')
  const targets = topicIds.slice(0, MAX_TOPICS)
  let calls = 0

  const job = (async () => {
    try {
      await worker(targets, async (topicId) => {
        if (calls >= MAX_LLM_CALLS_PER_DOC) return
        const chunks = chunksByTopic.get(topicId) ?? []
        if (chunks.length === 0) return
        const { data: topic } = await supabaseAdmin
          .from('topics')
          .select('name, document_id')
          .eq('id', topicId)
          .eq('user_id', userId)
          .maybeSingle()
        if (!topic) return
        const { data: document } = await supabaseAdmin
          .from('documents')
          .select('name')
          .eq('id', topic.document_id)
          .eq('user_id', userId)
          .maybeSingle()
        if (!document) return

        // 1) Generate and store notes for this topic.
        const generated = await generateNotes({
          topicName: topic.name,
          documentName: document.name,
          chunks,
        })
        calls += 1

        await supabaseAdmin.from('topic_notes').upsert(
          {
            user_id: userId,
            topic_id: topicId,
            document_id: topic.document_id,
            content: generated,
            source_pages: [],
          },
          { onConflict: 'user_id,topic_id' },
        )

        // 1b) Derive flashcards from the notes (no extra LLM call) and create due
        // review items so the student can start reviewing soon after upload.
        // Idempotent: existing flashcards/review items are never wiped.
        try {
          await ensureFlashcardsForTopic({ userId, topicId, documentId: topic.document_id })
        } catch (flashcardError) {
          console.error('[prep] flashcards failed for topic', topicId, flashcardError)
        }

        // 2) Generate a bank of 8 questions at the topic's level (default 2).
        // Best-effort: notes are already saved, so a question-bank failure
        // never blocks the topic from being marked prepared.
        try {
          const levelRows = await supabaseAdmin
            .from('topic_levels')
            .select('level')
            .eq('user_id', userId)
            .eq('topic_id', topicId)
            .maybeSingle()
          const topicLevel: Level | null = levelRows.data?.level
            ? (Number(levelRows.data.level) as Level)
            : 2

          const quizTopics = [{ id: topicId, name: topic.name }]
          const banked = await generateQuestions(
            chunks as { content: string; page_start: number | null; page_end: number | null; topic_id: string | null }[],
            quizTopics,
            8,
            {
              difficulty: 'medium',
              overrideLevel: topicLevel,
              topicLevels: new Map([[topicId, topicLevel]]),
              singleTopicId: topicId,
            },
          )
          calls += 1

          if (banked.length > 0) {
            await supabaseAdmin.from('questions').insert(
              banked.map((question, index) => ({
                user_id: userId,
                quiz_id: null,
                topic_id: question.topicId,
                position: index,
                question: question.question,
                type: question.type,
                options: question.type === 'mcq' ? question.options : null,
                correct_index: question.type === 'mcq' ? question.correctIndex : null,
                reference_answer: question.referenceAnswer,
                explanation: question.explanation,
                source_page: question.sourcePage,
                difficulty: question.level,
                is_bank: true,
              })),
            )
          }
        } catch (bankError) {
          console.error('[prep] question bank failed for topic', topicId, bankError)
        }
      }, CONCURRENCY)

      prepStatus.set(documentId, 'done')
    } catch (error) {
      console.error('[prep] failed for document', documentId, error)
      prepStatus.set(documentId, 'error')
    }
  })()

  prepJobs.set(documentId, job)
  return job
}
