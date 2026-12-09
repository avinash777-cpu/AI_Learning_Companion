import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { completeJson } from '../lib/llm'
import { resolveMcqSelection } from '../lib/mcq'
import {
  buildDiagnosisPrompt,
  buildFollowupPrompt,
  diagnosisSchema,
  followupGenerationSchema,
  groupAndCapDiagnoses,
} from '../lib/misconceptions'
import type {
  DiagnosisCandidate,
  MisconceptionCategory,
  MisconceptionConfidence,
} from '../lib/misconceptions'

export const attemptsRouter = Router()
export const misconceptionsRouter = Router()

type MisconceptionStatus = 'open' | 'persisting' | 'resolved' | 'dismissed'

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

interface DbAttemptAnswer {
  id: string
  question_id: string
  answer: string | null
  correct: boolean
  score: number | string
}

interface FollowupPayload {
  question: string
  options: string[]
  correctIndex: number
  round: number
  answered: boolean
}

interface EvidencePayload {
  sourcePage: number | null
  simplerExplanation: string | null
}

interface FollowupAnswerPayload {
  answer: string
  correct: boolean
  at: string
}

interface DbMisconception {
  id: string
  user_id: string
  attempt_id: string
  document_id: string
  topic_id: string | null
  question_id: string | null
  concept: string | null
  category: MisconceptionCategory
  confidence: MisconceptionConfidence
  diagnosis: string | null
  explanation: string | null
  evidence: unknown
  followup: unknown
  followup_answer: unknown
  status: MisconceptionStatus
  resolved_at: string | null
  created_at: string
}

interface TopicStatLite {
  topic_id: string
  accuracy: number | string
  questions_answered: number | string
}

interface StatsNote {
  strength: 'weak' | 'moderate' | 'strong'
  accuracy: number
  questionsAnswered: number
  topicName: string | null
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }
  return null
}

function parseFollowup(value: unknown): FollowupPayload | null {
  const raw = asObject(value)
  if (!raw || typeof raw.question !== 'string' || !Array.isArray(raw.options)) return null
  const correctIndex = Number(raw.correctIndex)
  if (!Number.isInteger(correctIndex) || correctIndex < 0) return null
  return {
    question: raw.question,
    options: raw.options.map((option) => String(option)),
    correctIndex,
    round: Number(raw.round) || 0,
    answered: Boolean(raw.answered),
  }
}

function parseEvidence(value: unknown): EvidencePayload {
  const raw = asObject(value) ?? {}
  return {
    sourcePage: typeof raw.sourcePage === 'number' ? raw.sourcePage : null,
    simplerExplanation:
      typeof raw.simplerExplanation === 'string' ? raw.simplerExplanation : null,
  }
}

function statsNoteFor(
  stat: TopicStatLite | undefined,
  topicName: string | null,
  category: MisconceptionCategory,
): StatsNote | null {
  if (!stat) return null
  const questionsAnswered = Number(stat.questions_answered) || 0
  if (questionsAnswered < 3) return null
  const accuracy = Number(stat.accuracy) || 0
  const pct = accuracy * 100
  const strength = pct >= 75 ? 'strong' : pct >= 50 ? 'moderate' : 'weak'
  const compatible =
    strength === 'moderate' ||
    (strength === 'weak' && (category === 'conceptual' || category === 'unclear')) ||
    (strength === 'strong' && (category === 'careless' || category === 'guess'))
  if (!compatible) return null
  return { strength, accuracy, questionsAnswered, topicName }
}

function serialize(row: DbMisconception, statsNote: StatsNote | null) {
  const followupPayload = parseFollowup(row.followup)
  const evidence = parseEvidence(row.evidence)
  const followup =
    followupPayload && row.status !== 'resolved' && row.status !== 'dismissed'
      ? {
          question: followupPayload.question,
          options: followupPayload.options,
          answered: followupPayload.answered,
          round: followupPayload.round,
        }
      : null

  return {
    id: row.id,
    attemptId: row.attempt_id,
    documentId: row.document_id,
    topicId: row.topic_id,
    questionId: row.question_id,
    concept: row.concept ?? '',
    category: row.category,
    confidence: row.confidence,
    diagnosis: row.diagnosis ?? '',
    explanation: row.explanation ?? '',
    sourcePage: evidence.sourcePage,
    status: row.status,
    followup,
    simplerExplanation: evidence.simplerExplanation,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
    statsNote,
  }
}

async function decorateRows(userId: string, rows: DbMisconception[]) {
  const topicIds = Array.from(
    new Set(rows.map((row) => row.topic_id).filter((id): id is string => Boolean(id))),
  )
  const statMap = new Map<string, TopicStatLite>()
  const topicNames = new Map<string, string>()

  if (topicIds.length > 0) {
    const [statsResult, topicsResult] = await Promise.all([
      supabaseAdmin
        .from('topic_stats')
        .select('topic_id, accuracy, questions_answered')
        .eq('user_id', userId)
        .in('topic_id', topicIds),
      supabaseAdmin.from('topics').select('id, name').eq('user_id', userId).in('id', topicIds),
    ])
    if (!statsResult.error) {
      for (const stat of (statsResult.data ?? []) as TopicStatLite[]) {
        statMap.set(stat.topic_id, stat)
      }
    }
    if (!topicsResult.error) {
      for (const topic of (topicsResult.data ?? []) as { id: string; name: string }[]) {
        topicNames.set(topic.id, topic.name)
      }
    }
  }

  return rows.map((row) => {
    const note = row.topic_id
      ? statsNoteFor(
          statMap.get(row.topic_id),
          topicNames.get(row.topic_id) ?? null,
          row.category,
        )
      : null
    return serialize(row, note)
  })
}

function correctAnswerText(question: DbQuestion): string {
  if (question.type === 'mcq' && Array.isArray(question.options) && question.correct_index != null) {
    return question.options[question.correct_index] ?? question.reference_answer ?? '—'
  }
  return question.reference_answer ?? '—'
}

function learnerAnswerText(answer: DbAttemptAnswer, question: DbQuestion): string {
  const raw = (answer.answer ?? '').trim()
  if (question.type === 'mcq' && Array.isArray(question.options)) {
    const selected = resolveMcqSelection(raw, question.options)
    if (selected != null) return question.options[selected]
  }
  return raw || '(no answer)'
}

attemptsRouter.post(
  '/:attemptId/diagnose',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const attemptId = z.string().uuid().parse(req.params.attemptId)

    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('attempts')
      .select('id, quiz_id')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle()
    if (attemptError) throw new HttpError(500, attemptError.message)
    if (!attempt) throw new HttpError(404, 'Attempt not found.')

    const { data: existing, error: existingError } = await supabaseAdmin
      .from('misconceptions')
      .select('*')
      .eq('user_id', userId)
      .eq('attempt_id', attemptId)
      .order('created_at', { ascending: true })
    if (existingError) throw new HttpError(500, existingError.message)

    if ((existing ?? []).length > 0) {
      res.json({
        attemptId,
        misconceptions: await decorateRows(userId, existing as DbMisconception[]),
      })
      return
    }

    const { data: quiz, error: quizError } = await supabaseAdmin
      .from('quizzes')
      .select('id, document_id')
      .eq('id', attempt.quiz_id)
      .eq('user_id', userId)
      .maybeSingle()
    if (quizError) throw new HttpError(500, quizError.message)
    if (!quiz) throw new HttpError(404, 'Quiz not found for this attempt.')

    const [questionsResult, answersResult] = await Promise.all([
      supabaseAdmin
        .from('questions')
        .select('*')
        .eq('quiz_id', attempt.quiz_id)
        .eq('user_id', userId)
        .order('position', { ascending: true }),
      supabaseAdmin
        .from('attempt_answers')
        .select('id, question_id, answer, correct, score')
        .eq('attempt_id', attemptId)
        .eq('user_id', userId),
    ])
    if (questionsResult.error) throw new HttpError(500, questionsResult.error.message)
    if (answersResult.error) throw new HttpError(500, answersResult.error.message)

    const questions = (questionsResult.data ?? []) as DbQuestion[]
    const questionMap = new Map(questions.map((question) => [question.id, question]))
    const wrong = ((answersResult.data ?? []) as DbAttemptAnswer[])
      .map((answer) => ({ answer, question: questionMap.get(answer.question_id) }))
      .filter(
        (entry): entry is { answer: DbAttemptAnswer; question: DbQuestion } =>
          Boolean(entry.question) && !entry.answer.correct,
      )
      .sort(
        (a, b) =>
          Number(a.answer.score) - Number(b.answer.score) ||
          a.question.position - b.question.position,
      )
      .slice(0, 5)

    if (wrong.length === 0) {
      res.json({ attemptId, misconceptions: [] })
      return
    }

    const topicIds = Array.from(
      new Set(
        wrong
          .map((entry) => entry.question.topic_id)
          .filter((id): id is string => Boolean(id)),
      ),
    )
    const topicNames = new Map<string, string>()
    if (topicIds.length > 0) {
      const { data: topics } = await supabaseAdmin
        .from('topics')
        .select('id, name')
        .eq('user_id', userId)
        .in('id', topicIds)
      for (const topic of (topics ?? []) as { id: string; name: string }[]) {
        topicNames.set(topic.id, topic.name)
      }
    }

    let candidates: DiagnosisCandidate[]
    try {
      candidates = await Promise.all(
        wrong.map(async ({ answer, question }) => {
          const raw = await completeJson(
            [
              {
                role: 'system',
                content:
                  'You are a patient tutor diagnosing misconceptions. Output strict JSON only, no prose or code fences.',
              },
              {
                role: 'user',
                content: buildDiagnosisPrompt({
                  topicName: question.topic_id
                    ? topicNames.get(question.topic_id) ?? null
                    : null,
                  question: question.question,
                  type: question.type,
                  options: question.type === 'mcq' ? question.options : null,
                  correctAnswer: correctAnswerText(question),
                  studentAnswer: learnerAnswerText(answer, question),
                  sourcePage: question.source_page,
                  existingExplanation: question.explanation,
                }),
              },
            ],
            diagnosisSchema,
            { temperature: 0.3, maxTokens: 2000, timeoutMs: 60_000 },
          )
          return {
            questionId: question.id,
            topicId: question.topic_id,
            sourcePage: question.source_page,
            raw: { ...raw, sourcePage: raw.sourcePage ?? question.source_page },
          }
        }),
      )
    } catch (error) {
      console.error('[misconceptions] diagnosis failed:', error)
      throw new HttpError(
        502,
        'We could not analyze these answers. Please try again.',
      )
    }

    const grouped = groupAndCapDiagnoses(candidates)
    if (grouped.length === 0) {
      res.json({ attemptId, misconceptions: [] })
      return
    }

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('misconceptions')
      .insert(
        grouped.map((item) => ({
          user_id: userId,
          attempt_id: attemptId,
          document_id: quiz.document_id,
          topic_id: item.topicId,
          question_id: item.questionId,
          concept: item.concept,
          category: item.category,
          confidence: item.confidence,
          diagnosis: item.diagnosis,
          explanation: item.explanation,
          evidence: {
            sourcePage: item.sourcePage,
            simplerExplanation: item.simplerExplanation,
          },
          status: 'open',
          followup: {
            question: item.followup.question,
            options: item.followup.options,
            correctIndex: item.followup.correctIndex,
            round: 0,
            answered: false,
          },
          followup_answer: null,
        })),
      )
      .select('*')
    if (insertError) {
      // A concurrent request may have inserted the same attempt first.
      if ((insertError as { code?: string }).code === '23505') {
        const { data: raced } = await supabaseAdmin
          .from('misconceptions')
          .select('*')
          .eq('user_id', userId)
          .eq('attempt_id', attemptId)
          .order('created_at', { ascending: true })
        res.json({
          attemptId,
          misconceptions: await decorateRows(userId, (raced ?? []) as DbMisconception[]),
        })
        return
      }
      throw new HttpError(500, insertError.message)
    }

    res.json({
      attemptId,
      misconceptions: await decorateRows(userId, (inserted ?? []) as DbMisconception[]),
    })
  }),
)

misconceptionsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const topicFilter =
      typeof req.query.topicId === 'string'
        ? z.string().uuid().parse(req.query.topicId)
        : null

    let query = supabaseAdmin
      .from('misconceptions')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['open', 'persisting'])
      .order('created_at', { ascending: false })
    if (topicFilter) query = query.eq('topic_id', topicFilter)

    const { data, error } = await query
    if (error) throw new HttpError(500, error.message)
    res.json({ misconceptions: await decorateRows(userId, (data ?? []) as DbMisconception[]) })
  }),
)

const followupSchema = z.object({
  answer: z.string().max(4000).default(''),
})

misconceptionsRouter.post(
  '/:id/followup',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const id = z.string().uuid().parse(req.params.id)
    const { answer } = followupSchema.parse(req.body)

    const { data: row, error } = await supabaseAdmin
      .from('misconceptions')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle()
    if (error) throw new HttpError(500, error.message)
    if (!row) throw new HttpError(404, 'Misconception not found.')

    const record = row as DbMisconception
    if (record.status === 'resolved' || record.status === 'dismissed') {
      throw new HttpError(409, 'This misconception is already closed.')
    }
    const followup = parseFollowup(record.followup)
    if (!followup) {
      throw new HttpError(409, 'There is no follow-up check to answer.')
    }
    if (followup.answered) {
      throw new HttpError(409, 'This follow-up check was already answered.')
    }

    const evidence = parseEvidence(record.evidence)
    const selected = resolveMcqSelection(answer, followup.options)
    const correct = selected != null && selected === followup.correctIndex
    const now = new Date().toISOString()
    const currentSimpler = evidence.simplerExplanation ?? record.explanation ?? ''
    const answerPayload: FollowupAnswerPayload = { answer, correct, at: now }

    if (correct) {
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('misconceptions')
        .update({
          status: 'resolved',
          resolved_at: now,
          followup: { ...followup, answered: true, round: Math.min(2, followup.round + 1) },
          followup_answer: answerPayload,
        })
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .single()
      if (updateError || !updated) {
        throw new HttpError(500, updateError?.message ?? 'Could not update the misconception.')
      }
      const [dto] = await decorateRows(userId, [updated as DbMisconception])
      res.json({
        correct: true,
        resolved: true,
        suggestNotes: false,
        simplerExplanation: null,
        misconception: dto,
      })
      return
    }

    const nextRound = followup.round + 1
    if (nextRound >= 2) {
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('misconceptions')
        .update({
          status: 'persisting',
          followup: { ...followup, answered: true, round: 2 },
          followup_answer: answerPayload,
        })
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .single()
      if (updateError || !updated) {
        throw new HttpError(500, updateError?.message ?? 'Could not update the misconception.')
      }
      const [dto] = await decorateRows(userId, [updated as DbMisconception])
      res.json({
        correct: false,
        resolved: false,
        suggestNotes: true,
        simplerExplanation: currentSimpler,
        misconception: dto,
      })
      return
    }

    let generated: {
      question: string
      options: string[]
      correctIndex: number
      simplerExplanation: string
    } | null = null
    try {
      generated = await completeJson(
        [
          {
            role: 'system',
            content:
              'You are a patient tutor writing a simpler check. Output strict JSON only, no prose or code fences.',
          },
          {
            role: 'user',
            content: buildFollowupPrompt({
              concept: record.concept ?? '',
              category: record.category,
              diagnosis: record.diagnosis ?? '',
              explanation: record.explanation ?? '',
              simplerExplanation: evidence.simplerExplanation,
              sourcePage: evidence.sourcePage,
            }),
          },
        ],
        followupGenerationSchema,
        { temperature: 0.3, maxTokens: 2000, timeoutMs: 60_000 },
      )
    } catch (generationError) {
      console.error('[misconceptions] simpler follow-up failed:', generationError)
    }

    const nextFollowup: FollowupPayload = generated
      ? {
          question: generated.question,
          options: generated.options,
          correctIndex: generated.correctIndex,
          round: 1,
          answered: false,
        }
      : { ...followup, answered: true, round: 1 }
    const nextEvidence: EvidencePayload = generated
      ? { ...evidence, simplerExplanation: generated.simplerExplanation }
      : evidence

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('misconceptions')
      .update({
        status: 'persisting',
        followup: nextFollowup,
        evidence: nextEvidence,
        followup_answer: answerPayload,
      })
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
      .single()
    if (updateError || !updated) {
      throw new HttpError(500, updateError?.message ?? 'Could not update the misconception.')
    }

    const [dto] = await decorateRows(userId, [updated as DbMisconception])
    res.json({
      correct: false,
      resolved: false,
      suggestNotes: !generated,
      simplerExplanation: currentSimpler,
      misconception: dto,
    })
  }),
)

misconceptionsRouter.post(
  '/:id/dismiss',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const id = z.string().uuid().parse(req.params.id)
    const { data, error } = await supabaseAdmin
      .from('misconceptions')
      .update({ status: 'dismissed', resolved_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle()
    if (error) throw new HttpError(500, error.message)
    if (!data) throw new HttpError(404, 'Misconception not found.')
    res.json({ ok: true })
  }),
)
