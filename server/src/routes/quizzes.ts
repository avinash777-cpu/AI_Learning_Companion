import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { generateQuestions } from '../lib/quiz-gen'
import type { QuizChunk, QuizTopic } from '../lib/quiz-gen'
import { gradeShortAnswer, recomputeTopicStats } from '../lib/grading'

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
}

const generateSchema = z.object({
  documentId: z.string().uuid(),
  topicId: z.string().uuid().nullable().optional(),
  retryQuestionIds: z.array(z.string().uuid()).min(1).max(15).optional(),
  count: z.number().int().min(1).max(15).default(5),
  difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
})

quizzesRouter.post(
  '/generate',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId, topicId, retryQuestionIds, count, difficulty } = generateSchema.parse(req.body)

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

    const generated = await generateQuestions(
      chunks,
      topics,
      count,
      difficulty,
      topicId ?? retryTopicIds[0] ?? null,
      retryQuestions.map((question) => question.question),
    )

    const quizTopicId =
      topicId ?? (retryTopicIds.length === 1 ? retryTopicIds[0] : null)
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
      })),
    })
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

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Resolves a multiple-choice answer to an option index. Accepts the
 * 0-based index the client sends, a letter (A-D), or the exact option
 * text, so a correct answer is never marked wrong because of format.
 */
function resolveMcqSelection(answer: string, options: string[] | null): number | null {
  const trimmed = answer.trim()
  if (trimmed === '') return null

  if (/^[0-3]$/.test(trimmed)) return Number(trimmed)
  if (/^[a-dA-D]$/.test(trimmed)) return trimmed.toUpperCase().charCodeAt(0) - 65

  if (options) {
    const target = normalizeText(trimmed)
    const found = options.findIndex((option) => normalizeText(option) === target)
    if (found >= 0) return found
  }

  return null
}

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
    })
  }),
)
