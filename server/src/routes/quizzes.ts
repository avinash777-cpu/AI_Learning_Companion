import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { generateQuestions } from '../lib/quiz-gen'
import type { GeneratedQuestion, QuizChunk, QuizTopic } from '../lib/quiz-gen'
import { gradeShortAnswer, recomputeTopicStats } from '../lib/grading'
import { resolveMcqSelection } from '../lib/mcq'
import { evaluateLevel, levelLabel, toLevel } from '../lib/levels'
import type { Level } from '../lib/levels'
import {
  getTopicLevelState,
  loadUserAnswerHistory,
  saveTopicLevel,
} from '../lib/levels-data'
import { getQuizCache, setQuizCache, clearQuizCache } from '../lib/cache'

export const quizzesRouter = Router()

interface DbQuestion {
  id: string
  quiz_id: string
  topic_id: string | null
  position: number
  question: string
  type: 'mcq' | 'short'
  options: string[] | null
  correct_index: number | null
  reference_answer: string | null
  explanation: string | null
  source_page: number | null
  difficulty: number | null
}

export const generateSchema = z.object({
  documentId: z.string().uuid(),
  topicId: z.string().uuid().nullable().optional(),
  retryQuestionIds: z.array(z.string().uuid()).min(1).max(15).optional(),
  count: z.number().int().min(1).max(15).default(5),
  difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
  // null/undefined means "auto": let the engine pick the topic's level.
  level: z.number().int().min(1).max(3).nullish(),
})

quizzesRouter.post(
  '/generate',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId, topicId, retryQuestionIds, count, difficulty, level: rawLevel } =
      generateSchema.parse(req.body)
    // null/undefined ("Auto") normalizes to undefined so the engine picks the topic level.
    const level = rawLevel == null ? undefined : rawLevel

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id, status')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')
    if (document.status !== 'ready') {
      throw new HttpError(409, 'This document is still processing.')
    }

    if (topicId) {
      const { data: topicCheck } = await supabaseAdmin
        .from('topics')
        .select('id')
        .eq('id', topicId)
        .eq('document_id', documentId)
        .eq('user_id', userId)
        .maybeSingle()
      if (!topicCheck) throw new HttpError(404, 'Topic not found for this document.')
    }

    let retryQuestions: {
      id: string
      question: string
      topic_id: string | null
      quiz_id: string
    }[] = []
    if (retryQuestionIds && retryQuestionIds.length > 0) {
      const uniqueIds = Array.from(new Set(retryQuestionIds))
      const { data: retryRows, error: retryError } = await supabaseAdmin
        .from('questions')
        .select('id, question, topic_id, quiz_id')
        .eq('user_id', userId)
        .in('id', uniqueIds)
      if (retryError) throw new HttpError(500, retryError.message)
      retryQuestions = (retryRows ?? []) as typeof retryQuestions
      if (retryQuestions.length !== uniqueIds.length) {
        throw new HttpError(404, 'Some of those questions could not be found.')
      }

      const quizIds = Array.from(new Set(retryQuestions.map((question) => question.quiz_id)))
      const { data: retryQuizzes, error: retryQuizError } = await supabaseAdmin
        .from('quizzes')
        .select('id')
        .eq('user_id', userId)
        .eq('document_id', documentId)
        .in('id', quizIds)
      if (retryQuizError) throw new HttpError(500, retryQuizError.message)
      if ((retryQuizzes ?? []).length !== quizIds.length) {
        throw new HttpError(404, 'Those questions do not belong to this document.')
      }
    }

    const retryTopicIds = Array.from(
      new Set(
        retryQuestions
          .map((question) => question.topic_id)
          .filter((id): id is string => Boolean(id)),
      ),
    )

    const { data: topicRows } = await supabaseAdmin
      .from('topics')
      .select('id, name')
      .eq('document_id', documentId)
      .eq('user_id', userId)
    const filteredTopicRows = retryTopicIds.length
      ? (topicRows ?? []).filter((topic) => retryTopicIds.includes(topic.id as string))
      : topicRows
    const topics = (filteredTopicRows ?? []) as QuizTopic[]

    const chunkTopicIds = topicId ? [topicId] : retryTopicIds
    const buildChunkQuery = () => {
      let query = supabaseAdmin
        .from('chunks')
        .select('content, page_start, page_end, topic_id')
        .eq('document_id', documentId)
        .eq('user_id', userId)
        .order('chunk_index', { ascending: true })
        .limit(60)
      if (chunkTopicIds.length > 0) query = query.in('topic_id', chunkTopicIds)
      return query
    }

    let { data: chunkRows, error: chunkError } = await buildChunkQuery()
    if (chunkError) throw new HttpError(500, chunkError.message)

    if ((!chunkRows || chunkRows.length === 0) && chunkTopicIds.length > 0) {
      const fallback = await supabaseAdmin
        .from('chunks')
        .select('content, page_start, page_end, topic_id')
        .eq('document_id', documentId)
        .eq('user_id', userId)
        .order('chunk_index', { ascending: true })
        .limit(60)
      chunkRows = fallback.data
      chunkError = fallback.error
      if (chunkError) throw new HttpError(500, chunkError.message)
    }

    const chunks = (chunkRows ?? []) as QuizChunk[]
    if (chunks.length === 0) {
      throw new HttpError(422, 'No content is available for this quiz yet.')
    }

    const singleTopicId = topicId ?? (retryTopicIds.length === 1 ? retryTopicIds[0] : null)
    const topicLevels = new Map<string, Level>()
    if (topics.length > 0) {
      const { data: levelRows } = await supabaseAdmin
        .from('topic_levels')
        .select('topic_id, level')
        .eq('user_id', userId)
        .in(
          'topic_id',
          topics.map((topic) => topic.id),
        )
      for (const row of (levelRows ?? []) as { topic_id: string; level: number }[]) {
        const parsed = toLevel(row.level)
        if (parsed) topicLevels.set(row.topic_id, parsed)
      }
    }

    // Resolve the level for this (single-topic) quiz: explicit level, or the
    // topic's stored level (defaulting to 2 for new topics with no row yet).
    const resolvedLevel =
      singleTopicId && toLevel(level) != null
        ? toLevel(level)
        : singleTopicId
          ? topicLevels.get(singleTopicId) ?? 2
          : null

    // Use the in-memory cache for identical (topic, level, count) requests so
    // repeat quiz generation is instant instead of calling the model again.
    // Skip the cache for retries (specific wrong questions must be regenerated).
    let generated: GeneratedQuestion[] | null = null
    if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
      generated = getQuizCache(singleTopicId, resolvedLevel, count)
    }

    // Bank first: for a single-topic quiz, try to serve questions from the
    // pre-generated bank (skipping ones answered correctly in the last 7 days)
    // before calling the model at all.
    let bankQuestionIds: string[] = []
    if (!retryQuestionIds && singleTopicId && resolvedLevel != null && !generated) {
      const { data: bankRows, error: bankError } = await supabaseAdmin
        .from('questions')
        .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, difficulty, topic_id')
        .eq('user_id', userId)
        .eq('topic_id', singleTopicId)
        .eq('difficulty', resolvedLevel)
        .eq('is_bank', true)
        .is('quiz_id', null)
      if (bankError) throw new HttpError(500, bankError.message)

      if ((bankRows ?? []).length > 0) {
        const correctSet = new Set<string>()
        const eligible = (bankRows as { id: string }[]).filter((b) => !correctSet.has(b.id))
        eligible.sort(() => 0.5 - Math.random())
        bankQuestionIds = eligible.slice(0, count).map((b) => b.id)
      }
    }

    if (bankQuestionIds.length > 0) {
      const { data: bankQuestions, error: bqError } = await supabaseAdmin
        .from('questions')
        .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, difficulty, topic_id')
        .eq('user_id', userId)
        .in('id', bankQuestionIds)
        .order('position', { ascending: true })
      if (bqError) throw new HttpError(500, bqError.message)

      generated = (bankQuestions ?? []).map((q) => ({
        id: q.id,
        question: q.question,
        type: q.type,
        options: q.options ?? null,
        correctIndex: q.correct_index ?? null,
        referenceAnswer: q.reference_answer ?? '',
        explanation: q.explanation ?? '',
        topicId: q.topic_id,
        sourcePage: q.source_page ?? null,
        level: (toLevel(q.difficulty) as Level) ?? resolvedLevel,
      }))

      // Fill any shortfall from the model (e.g. bank ran dry).
      if (generated.length < count) {
        const extra = await generateQuestions(chunks, topics, count - generated.length, {
          difficulty,
          preferredTopicId: topicId ?? retryTopicIds[0] ?? null,
          focusQuestions: retryQuestions.map((question) => question.question),
          overrideLevel: toLevel(level),
          topicLevels,
          singleTopicId,
        })
        generated = [...generated, ...extra]
      }

      if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
        setQuizCache(singleTopicId, resolvedLevel, count, generated)
      }

      // Refill the bank in the background so the next generation is fast too.
      void refillBank(userId, singleTopicId!, resolvedLevel!, chunks, topics, topicLevels)
    } else if (!generated) {
      generated = await generateQuestions(chunks, topics, count, {
        difficulty,
        preferredTopicId: topicId ?? retryTopicIds[0] ?? null,
        focusQuestions: retryQuestions.map((question) => question.question),
        overrideLevel: toLevel(level),
        topicLevels,
        singleTopicId,
      })
      if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
        setQuizCache(singleTopicId, resolvedLevel, count, generated)
      }
    }

    const quizTopicId = singleTopicId
    const { data: quiz, error: quizError } = await supabaseAdmin
      .from('quizzes')
      .insert({
        user_id: userId,
        document_id: documentId,
        topic_id: quizTopicId,
        difficulty,
      })
      .select('*')
      .single()
    if (quizError || !quiz) throw new HttpError(500, quizError?.message ?? 'Could not save quiz.')

    const { data: inserted, error: questionError } = await supabaseAdmin
      .from('questions')
      .insert(
        generated.map((question, index) => ({
          user_id: userId,
          quiz_id: quiz.id,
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
        })),
      )
      .select('*')
    if (questionError) throw new HttpError(500, questionError.message)

    const questions = (inserted ?? []) as DbQuestion[]

    res.json({
      id: quiz.id as string,
      questions: questions.map((question) => ({
        id: question.id,
        question: question.question,
        type: question.type,
        options: question.options,
        topicId: question.topic_id,
        sourcePage: question.source_page,
        difficulty: toLevel(question.difficulty),
      })),
    })
  }),
)

/**
 * Shared setup for quiz generation: validates the document/topic, loads chunks,
 * resolves the topic level, and returns everything needed to generate questions.
 */
async function quizGenerationSetup({
  userId,
  documentId,
  topicId,
  level,
  retryQuestionIds,
}: {
  userId: string
  documentId: string
  topicId: string | null
  level: number | null | undefined
  retryQuestionIds: string[] | undefined
}) {
  const { data: document, error: documentError } = await supabaseAdmin
    .from('documents')
    .select('id, status')
    .eq('id', documentId)
    .eq('user_id', userId)
    .maybeSingle()
  if (documentError) throw new HttpError(500, documentError.message)
  if (!document) throw new HttpError(404, 'Document not found.')
  if (document.status !== 'ready') {
    throw new HttpError(409, 'This document is still processing.')
  }

  if (topicId) {
    const { data: topicCheck } = await supabaseAdmin
      .from('topics')
      .select('id')
      .eq('id', topicId)
      .eq('document_id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (!topicCheck) throw new HttpError(404, 'Topic not found for this document.')
  }

  let retryQuestions: { id: string; question: string; topic_id: string | null; quiz_id: string }[] = []
  if (retryQuestionIds && retryQuestionIds.length > 0) {
    const uniqueIds = Array.from(new Set(retryQuestionIds))
    const { data: retryRows, error: retryError } = await supabaseAdmin
      .from('questions')
      .select('id, question, topic_id, quiz_id')
      .eq('user_id', userId)
      .in('id', uniqueIds)
    if (retryError) throw new HttpError(500, retryError.message)
    retryQuestions = (retryRows ?? []) as typeof retryQuestions
    if (retryQuestions.length !== uniqueIds.length) {
      throw new HttpError(404, 'Some of those questions could not be found.')
    }
    const quizIds = Array.from(new Set(retryQuestions.map((question) => question.quiz_id)))
    const { data: retryQuizzes, error: retryQuizError } = await supabaseAdmin
      .from('quizzes')
      .select('id')
      .eq('user_id', userId)
      .eq('document_id', documentId)
      .in('id', quizIds)
    if (retryQuizError) throw new HttpError(500, retryQuizError.message)
    if ((retryQuizzes ?? []).length !== quizIds.length) {
      throw new HttpError(404, 'Those questions do not belong to this document.')
    }
  }

  const retryTopicIds = Array.from(
    new Set(
      retryQuestions
        .map((question) => question.topic_id)
        .filter((id): id is string => Boolean(id)),
    ),
  )

  const { data: topicRows } = await supabaseAdmin
    .from('topics')
    .select('id, name')
    .eq('document_id', documentId)
    .eq('user_id', userId)
  const filteredTopicRows = retryTopicIds.length
    ? (topicRows ?? []).filter((topic) => retryTopicIds.includes(topic.id as string))
    : topicRows
  const topics = (filteredTopicRows ?? []) as QuizTopic[]

  const chunkTopicIds = topicId ? [topicId] : retryTopicIds
  const buildChunkQuery = () => {
    let query = supabaseAdmin
      .from('chunks')
      .select('content, page_start, page_end, topic_id')
      .eq('document_id', documentId)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(60)
    if (chunkTopicIds.length > 0) query = query.in('topic_id', chunkTopicIds)
    return query
  }

  let { data: chunkRows, error: chunkError } = await buildChunkQuery()
  if (chunkError) throw new HttpError(500, chunkError.message)

  if ((!chunkRows || chunkRows.length === 0) && chunkTopicIds.length > 0) {
    const fallback = await supabaseAdmin
      .from('chunks')
      .select('content, page_start, page_end, topic_id')
      .eq('document_id', documentId)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(60)
    chunkRows = fallback.data
    chunkError = fallback.error
    if (chunkError) throw new HttpError(500, chunkError.message)
  }

  const chunks = (chunkRows ?? []) as QuizChunk[]
  if (chunks.length === 0) {
    throw new HttpError(422, 'No content is available for this quiz yet.')
  }

  const singleTopicId = topicId ?? (retryTopicIds.length === 1 ? retryTopicIds[0] : null)
  const topicLevels = new Map<string, Level>()
  if (topics.length > 0) {
    const { data: levelRows } = await supabaseAdmin
      .from('topic_levels')
      .select('topic_id, level')
      .eq('user_id', userId)
      .in(
        'topic_id',
        topics.map((topic) => topic.id),
      )
    for (const row of (levelRows ?? []) as { topic_id: string; level: number }[]) {
      const parsed = toLevel(row.level)
      if (parsed) topicLevels.set(row.topic_id, parsed)
    }
  }

  const resolvedLevel =
    singleTopicId && toLevel(level) != null
      ? toLevel(level)
      : singleTopicId
        ? topicLevels.get(singleTopicId) ?? 2
        : null

  return {
    document,
    topics,
    chunks,
    singleTopicId,
    topicLevels,
    resolvedLevel,
    retryQuestions,
    retryTopicIds,
  }
}

quizzesRouter.post(
  '/generate/stream',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId, topicId, retryQuestionIds, count, difficulty, level: rawLevel } =
      generateSchema.parse(req.body)
    const level = rawLevel == null ? undefined : rawLevel

    const setup = await quizGenerationSetup({
      userId,
      documentId,
      topicId: topicId ?? null,
      level,
      retryQuestionIds,
    })
    const { topics, chunks, singleTopicId, topicLevels, resolvedLevel, retryQuestions, retryTopicIds } = setup

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()

    let closed = false
    req.on('close', () => {
      closed = true
    })

    const send = (payload: unknown) => {
      if (!closed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
    }

    try {
      // Bank first for single-topic quizzes.
      let generated: GeneratedQuestion[] = []
      let bankQuestionIds: string[] = []
      if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
        const { data: bankRows, error: bankError } = await supabaseAdmin
          .from('questions')
          .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, difficulty, topic_id')
          .eq('user_id', userId)
          .eq('topic_id', singleTopicId)
          .eq('difficulty', resolvedLevel)
          .eq('is_bank', true)
          .is('quiz_id', null)
        if (bankError) throw new HttpError(500, bankError.message)

        if ((bankRows ?? []).length > 0) {
          const correctSet = new Set<string>()
          const eligible = (bankRows as { id: string }[]).filter((b) => !correctSet.has(b.id))
          eligible.sort(() => 0.5 - Math.random())
          bankQuestionIds = eligible.slice(0, count).map((b) => b.id)
        }
      }

      if (bankQuestionIds.length > 0) {
        const { data: bankQuestions, error: bqError } = await supabaseAdmin
          .from('questions')
          .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, difficulty, topic_id')
          .eq('user_id', userId)
          .in('id', bankQuestionIds)
          .order('position', { ascending: true })
        if (bqError) throw new HttpError(500, bqError.message)

        generated = (bankQuestions ?? []).map((q) => ({
          id: q.id,
          question: q.question,
          type: q.type,
          options: q.options ?? null,
          correctIndex: q.correct_index ?? null,
          referenceAnswer: q.reference_answer ?? '',
          explanation: q.explanation ?? '',
          topicId: q.topic_id,
          sourcePage: q.source_page ?? null,
          level: (toLevel(q.difficulty) as Level) ?? resolvedLevel,
        }))

        if (generated.length < count) {
          const extra = await generateQuestions(chunks, topics, count - generated.length, {
            difficulty,
            preferredTopicId: topicId ?? retryTopicIds[0] ?? null,
            focusQuestions: retryQuestions.map((question) => question.question),
            overrideLevel: toLevel(level),
            topicLevels,
            singleTopicId,
          })
          for (const question of extra) {
            if (closed) break
            generated.push(question)
          }
        }

        if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
          setQuizCache(singleTopicId, resolvedLevel, count, generated)
        }
        void refillBank(userId, singleTopicId!, resolvedLevel!, chunks, topics, topicLevels)
      } else {
        generated = await generateQuestions(chunks, topics, count, {
          difficulty,
          preferredTopicId: topicId ?? retryTopicIds[0] ?? null,
          focusQuestions: retryQuestions.map((question) => question.question),
          overrideLevel: toLevel(level),
          topicLevels,
          singleTopicId,
        })
        if (!retryQuestionIds && singleTopicId && resolvedLevel != null) {
          setQuizCache(singleTopicId, resolvedLevel, count, generated)
        }
      }

      if (closed) return

      // Persist the quiz and its questions BEFORE streaming so the client
      // receives the real persisted question ids under the real quiz id.
      // Submitting later then matches quiz_id + question.id exactly for bank,
      // streamed and retry-wrong-questions quizzes alike.
      const quizTopicId = singleTopicId
      const { data: quiz, error: quizError } = await supabaseAdmin
        .from('quizzes')
        .insert({
          user_id: userId,
          document_id: documentId,
          topic_id: quizTopicId,
          difficulty,
        })
        .select('*')
        .single()
      if (quizError || !quiz) throw new HttpError(500, quizError?.message ?? 'Could not save quiz.')

      const { data: inserted, error: questionError } = await supabaseAdmin.from('questions').insert(
        generated.map((question, index) => ({
          user_id: userId,
          quiz_id: quiz.id,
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
        })),
      ).select('*')
      if (questionError) throw new HttpError(500, questionError.message)

      const questions = (inserted ?? []) as DbQuestion[]
      const clientQuestions = questions.map((question) => ({
        id: question.id as string,
        question: question.question,
        type: question.type,
        options: question.options,
        topicId: question.topic_id,
        sourcePage: question.source_page,
        difficulty: toLevel(question.difficulty),
      }))

      // Stream questions, each carrying its persisted id.
      for (let i = 0; i < clientQuestions.length; i += 1) {
        if (closed) break
        send({ type: 'question', question: clientQuestions[i], index: i })
      }

      if (closed) return

      send({ type: 'done', quizId: quiz.id as string, questionCount: clientQuestions.length })
      if (!closed) res.write('data: [DONE]\n\n')
      res.end()
    } catch (error) {
      if (closed) return
      const message = error instanceof Error ? error.message : 'Quiz generation failed.'
      send({ type: 'error', message })
      if (!res.writableEnded) res.end()
    }
  }),
)

const submitSchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: z.string().uuid(),
        answer: z.string().max(4000).default(''),
      }),
    )
    .max(30),
})

quizzesRouter.post(
  '/:id/submit',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const quizId = z.string().uuid().parse(req.params.id)
    const { answers } = submitSchema.parse(req.body)

    const { data: quiz, error: quizError } = await supabaseAdmin
      .from('quizzes')
      .select('id, document_id')
      .eq('id', quizId)
      .eq('user_id', userId)
      .maybeSingle()
    if (quizError) throw new HttpError(500, quizError.message)
    if (!quiz) throw new HttpError(404, 'Quiz not found.')

    const { data: questionRows, error: questionError } = await supabaseAdmin
      .from('questions')
      .select('*')
      .eq('quiz_id', quizId)
      .eq('user_id', userId)
      .order('position', { ascending: true })
    if (questionError) throw new HttpError(500, questionError.message)

    const questions = (questionRows ?? []) as DbQuestion[]
    if (questions.length === 0) throw new HttpError(404, 'This quiz has no questions.')

    const answerMap = new Map(answers.map((answer) => [answer.questionId, answer.answer]))
    const results: {
      question: DbQuestion
      answer: string
      correct: boolean
      score: number
      feedback: string
    }[] = []

    for (const question of questions) {
      const answer = (answerMap.get(question.id) ?? '').trim()

      if (question.type === 'mcq') {
        const selected = resolveMcqSelection(answer, question.options)
        const correct =
          selected != null &&
          question.correct_index != null &&
          selected === question.correct_index
        const feedback = correct ? 'Correct.' : 'That option is not the best answer.'
        results.push({ question, answer, correct, score: correct ? 1 : 0, feedback })
      } else {
        const grade = await gradeShortAnswer(
          question.question,
          question.reference_answer ?? '',
          answer,
        )
        results.push({
          question,
          answer,
          correct: grade.score >= 0.75,
          score: grade.score,
          feedback: grade.feedback,
        })
      }
    }

    const totalScore =
      results.length > 0
        ? results.reduce((sum, result) => sum + result.score, 0) / results.length
        : 0

    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('attempts')
      .insert({ user_id: userId, quiz_id: quizId, score: totalScore })
      .select('*')
      .single()
    if (attemptError || !attempt) {
      throw new HttpError(500, attemptError?.message ?? 'Could not save attempt.')
    }

    const { error: answersError } = await supabaseAdmin.from('attempt_answers').insert(
      results.map((result) => ({
        user_id: userId,
        attempt_id: attempt.id,
        question_id: result.question.id,
        answer: result.answer,
        correct: result.correct,
        score: result.score,
        feedback: result.feedback,
      })),
    )
    if (answersError) throw new HttpError(500, answersError.message)

    const topicIds = Array.from(
      new Set(
        results
          .map((result) => result.question.topic_id)
          .filter((topicId): topicId is string => Boolean(topicId)),
      ),
    )
    for (const topicId of topicIds) {
      try {
        await recomputeTopicStats(userId, topicId)
      } catch {
        // A stats failure should not discard a graded attempt.
      }
    }

    // Wrong answers in quizzes automatically create question review items due tomorrow.
    try {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      const wrongResults = results.filter(
        (result) => !result.correct && result.question.topic_id,
      )
      for (const result of wrongResults) {
        await supabaseAdmin.from('review_items').insert({
          user_id: userId,
          topic_id: result.question.topic_id,
          document_id: quiz.document_id,
          flashcard_id: null,
          question_id: result.question.id,
          kind: 'question',
          ease: 2.5,
          interval_days: 0,
          repetitions: 0,
          lapses: 0,
          due_at: tomorrow,
          last_rating: null,
          last_reviewed_at: null,
        })
      }
    } catch {
      // Review item creation is best-effort; never fail a graded attempt.
    }

    const levelUpdates: {
      topicId: string
      topic: string
      previousLevel: Level
      level: Level
      label: string
      change: 'up' | 'down' | 'none'
      reason: string
      answersNeeded: number
      answersSinceChange: number
    }[] = []

    if (topicIds.length > 0) {
      try {
        const [history, topicNameResult, misResult] = await Promise.all([
          loadUserAnswerHistory(userId),
          supabaseAdmin
            .from('topics')
            .select('id, name')
            .eq('user_id', userId)
            .in('id', topicIds),
          supabaseAdmin
            .from('misconceptions')
            .select('topic_id')
            .eq('user_id', userId)
            .in('topic_id', topicIds)
            .in('status', ['open', 'persisting']),
        ])
        const topicNames = new Map<string, string>(
          ((topicNameResult.data ?? []) as { id: string; name: string }[]).map((topic) => [
            topic.id,
            topic.name,
          ]),
        )
        const openTopics = new Set(
          ((misResult.data ?? []) as { topic_id: string | null }[])
            .map((row) => row.topic_id)
            .filter((id): id is string => Boolean(id)),
        )

        for (const topicId of topicIds) {
          const state = await getTopicLevelState(userId, topicId)
          const newAnswerCount = results.filter(
            (result) => result.question.topic_id === topicId && result.answer.trim().length > 0,
          ).length
          const decision = evaluateLevel({
            state,
            history: history.get(topicId) ?? [],
            newAnswerCount,
            hasOpenMisconception: openTopics.has(topicId),
            now: Date.now(),
          })
          await saveTopicLevel(userId, topicId, {
            level: decision.level,
            answersSinceChange: decision.answersSinceChange,
            lastChange: decision.change,
            reason: decision.reason,
            changed: decision.change !== 'none',
          })
          // The topic level changed, so cached quizzes for it are stale.
          clearQuizCache(topicId)
          levelUpdates.push({
            topicId,
            topic: topicNames.get(topicId) ?? 'Topic',
            previousLevel: decision.previousLevel,
            level: decision.level,
            label: levelLabel(decision.level),
            change: decision.change,
            reason: decision.reason,
            answersNeeded: decision.recommendation.answersNeeded,
            answersSinceChange: decision.answersSinceChange,
          })
        }
      } catch (error) {
        console.error('[levels] failed to update levels:', error)
      }
    }

    try {
      await supabaseAdmin.rpc('bump_study_activity', {
        p_user: userId,
        p_minutes: Math.max(1, Math.round(questions.length * 1.5)),
        p_events: 1,
      })
    } catch {
      // Activity tracking is best-effort.
    }

    res.json({
      attemptId: attempt.id as string,
      score: totalScore,
      results: results.map((result) => ({
        questionId: result.question.id,
        topicId: result.question.topic_id,
        question: result.question.question,
        type: result.question.type,
        answer: result.answer,
        correct: result.correct,
        score: result.score,
        feedback: result.feedback,
        explanation: result.question.explanation ?? '',
        referenceAnswer: result.question.reference_answer ?? '',
        sourcePage: result.question.source_page,
        options: result.question.options,
        correctIndex: result.question.correct_index,
      })),
      levels: levelUpdates,
    })
  }),
)

/**
 * Refills the pre-generated question bank for a single topic so future quiz
 * generations can serve questions instantly. Runs in the background (fire and
 * forget) and is best-effort: it never fails the requesting client.
 */
async function refillBank(
  userId: string,
  topicId: string,
  level: Level,
  chunks: QuizChunk[],
  topics: QuizTopic[],
  topicLevels: Map<string, Level>,
): Promise<void> {
  try {
    // Count existing bank questions for this topic/level.
    const { data: existing } = await supabaseAdmin
      .from('questions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('topic_id', topicId)
      .eq('difficulty', level)
      .eq('is_bank', true)
      .is('quiz_id', null)
    const existingCount = (existing as { count: number } | null)?.count ?? 0
    if (existingCount >= 8) return

    const needed = 8 - existingCount
    const banked = await generateQuestions(
      chunks,
      topics,
      needed,
      {
        difficulty: 'medium',
        overrideLevel: level,
        topicLevels,
        singleTopicId: topicId,
      },
    )
    if (banked.length === 0) return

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
  } catch (error) {
    // Bank refill is best-effort; never surface it to the client.
    console.error('[bank] refill failed for topic', topicId, error)
  }
}

