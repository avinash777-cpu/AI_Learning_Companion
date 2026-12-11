import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { scheduleReview, type ScheduleInput, type ReviewRating } from '../lib/scheduler'
import { resolveMcqSelection } from '../lib/mcq'

const DAY_MS = 24 * 60 * 60 * 1000

export const reviewsRouter = Router()

const rateSchema = z.object({
  rating: z.enum(['forgot', 'hard', 'good', 'easy']),
  answer: z.string().max(4000).optional().nullable(),
})

const quizSchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(5),
})

function localStartOfDay(iso: string): string {
  const d = new Date(iso)
  d.setHours(0, 0, 0, 0)
  return d.toISOString()
}

function localEndOfDay(iso: string): string {
  const d = new Date(iso)
  d.setHours(23, 59, 59, 999)
  return d.toISOString()
}

function isoDateOnly(iso: string): string {
  return iso.slice(0, 10)
}

/**
 * Source label for a card, mirroring the client pageLabel() helper:
 * presentations use "Slide N", PDFs use "p. N".
 */
function sourceLabelOf(documentName: string | null | undefined, page: number | null, fallback: string): string {
  const pageText = page != null ? String(page) : '?'
  const prefix = documentName?.toLowerCase().endsWith('.pptx') ? 'Slide' : 'p.'
  return page != null ? `${prefix} ${pageText}` : fallback
}

function firstOf<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null
  if (Array.isArray(value)) return value[0] ?? null
  return value
}

function intervalPreviews(item: {
  ease: number
  interval_days: number
  repetitions: number
  lapses: number
}): Record<ReviewRating, number> {
  const base = {
    ease: item.ease,
    intervalDays: item.interval_days,
    repetitions: item.repetitions,
    lapses: item.lapses,
    now: () => Date.now(),
  }
  return {
    forgot: scheduleReview({ ...base, rating: 'forgot' }).intervalDays,
    hard: scheduleReview({ ...base, rating: 'hard' }).intervalDays,
    good: scheduleReview({ ...base, rating: 'good' }).intervalDays,
    easy: scheduleReview({ ...base, rating: 'easy' }).intervalDays,
  }
}

reviewsRouter.get(
  '/due',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const limit = z.coerce.number().int().min(1).max(100).default(20).parse(req.query.limit)
    const topicId = typeof req.query.topicId === 'string' ? z.string().uuid().parse(req.query.topicId) : null
    const now = new Date().toISOString()

    let dueQuery = supabaseAdmin
      .from('review_items')
      .select(
        `*,
        flashcards (front, back, source_page, source_kind),
        questions (id, question, type, options, correct_index, reference_answer, explanation, source_page),
        topics (name),
        documents (name)`,
      )
      .eq('user_id', userId)
      .lte('due_at', now)
      .order('due_at', { ascending: true })
      .limit(limit)
    if (topicId) dueQuery = dueQuery.eq('topic_id', topicId)
    const { data: items, error } = await dueQuery
    if (error) throw new HttpError(500, error.message)

    const due = (items ?? []).map((item: any) => {
      const flashcard = firstOf(item.flashcards)
      const question = firstOf(item.questions)
      const topic = firstOf(item.topics)
      const document = firstOf(item.documents)
      const topicName = topic?.name ?? 'Topic'
      let sourceLabel = topicName
      if (item.kind === 'flashcard' && flashcard) {
        sourceLabel = sourceLabelOf(document?.name, flashcard.source_page ?? null, topicName)
      } else if (item.kind === 'question' && question) {
        sourceLabel = sourceLabelOf(document?.name, question.source_page ?? null, topicName)
      }

      let front: string | null = null
      let back: string | null = null
      let questionText: string | null = null
      let options: string[] | null = null
      let correctIndex: number | null = null
      let referenceAnswer: string | null = null
      let explanation: string | null = null
      let sourcePage: number | null = null

      if (item.kind === 'flashcard' && flashcard) {
        front = flashcard.front ?? null
        back = flashcard.back ?? null
        sourcePage = flashcard.source_page ?? null
      } else if (item.kind === 'question' && question) {
        questionText = question.question ?? null
        options = question.options ?? null
        correctIndex = question.correct_index ?? null
        referenceAnswer = question.reference_answer ?? null
        explanation = question.explanation ?? null
        sourcePage = question.source_page ?? null
      }

      return {
        id: item.id,
        kind: item.kind,
        topicId: item.topic_id,
        topicName,
        sourceLabel,
        dueAt: item.due_at,
        lastRating: item.last_rating,
        intervalDays: item.interval_days,
        ease: item.ease,
        repetitions: item.repetitions,
        intervalPreviews: intervalPreviews(item),
        front,
        back,
        question: questionText,
        options,
        correctIndex,
        referenceAnswer,
        explanation,
        sourcePage,
      }
    })

    res.json({ due })
  }),
)

reviewsRouter.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const now = new Date()
    const todayStart = localStartOfDay(now.toISOString())
    const todayEnd = localEndOfDay(now.toISOString())
    const weekEnd = new Date(now.getTime() + 7 * DAY_MS).toISOString()

    const { data: items, error: itemsError } = await supabaseAdmin
      .from('review_items')
      .select('id, topic_id, due_at, last_rating, kind, ease, interval_days, repetitions, lapses')
      .eq('user_id', userId)
      .order('due_at', { ascending: true })
    if (itemsError) throw new HttpError(500, itemsError.message)

    const allItems = (items ?? []) as {
      id: string
      topic_id: string
      due_at: string
      last_rating: string | null
      kind: string
      ease: number
      interval_days: number
      repetitions: number
      lapses: number
    }[]

    const dueNow = allItems.filter((i) => i.due_at <= now.toISOString()).length
    const newCards = allItems.filter((i) => i.kind === 'flashcard' && i.last_rating == null).length
    const dueToday = allItems.filter(
      (i) => i.due_at >= todayStart && i.due_at <= todayEnd,
    ).length
    const dueThisWeek = allItems.filter(
      (i) => i.due_at >= todayStart && i.due_at <= weekEnd,
    ).length

    const nextDue = allItems.length > 0 ? allItems[0].due_at : null

    const topicIds = Array.from(new Set(allItems.map((i) => i.topic_id)))
    const { data: topicRows, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, name')
      .eq('user_id', userId)
      .in('id', topicIds)
    if (topicError) throw new HttpError(500, topicError.message)
    const topicNames = new Map(
      (topicRows ?? []).map((t: { id: string; name: string }) => [t.id, t.name]),
    )

    const perTopic = allItems
      .reduce<Map<string, number>>((acc, item) => {
        acc.set(item.topic_id, (acc.get(item.topic_id) ?? 0) + 1)
        return acc
      }, new Map())
    const perTopicList = [...perTopic.entries()].map(([topicId, due]) => ({
      topicId,
      topicName: topicNames.get(topicId) ?? 'Topic',
      due,
    }))

    const { data: logRows, error: logError } = await supabaseAdmin
      .from('review_log')
      .select('topic_id, rating, reviewed_at')
      .eq('user_id', userId)
      .order('reviewed_at', { ascending: true })
    if (logError) throw new HttpError(500, logError.message)

    const ratingsByTopic = new Map<string, string[]>()
    for (const row of (logRows ?? []) as { topic_id: string; rating: string }[]) {
      const list = ratingsByTopic.get(row.topic_id) ?? []
      list.push(row.rating)
      ratingsByTopic.set(row.topic_id, list)
    }
    const retentionByTopic = new Map<string, number | null>()
    for (const [topicId, ratings] of ratingsByTopic.entries()) {
      const last10 = ratings.slice(-10)
      if (last10.length < 5) {
        retentionByTopic.set(topicId, null)
        continue
      }
      const goodOrEasy = last10.filter((r) => r === 'good' || r === 'easy').length
      retentionByTopic.set(topicId, Number(((goodOrEasy / last10.length) * 100).toFixed(0)) / 100)
    }

    const forecast: { date: string; due: number }[] = []
    const cursor = new Date(now)
    cursor.setHours(0, 0, 0, 0)
    for (let i = 0; i < 14; i++) {
      const dayStart = new Date(cursor)
      const dayEnd = new Date(cursor)
      dayEnd.setHours(23, 59, 59, 999)
      const dayDue = allItems.filter(
        (item) => item.due_at >= dayStart.toISOString() && item.due_at <= dayEnd.toISOString(),
      ).length
      forecast.push({ date: isoDateOnly(dayStart.toISOString()), due: dayDue })
      cursor.setDate(cursor.getDate() + 1)
    }

    res.json({
      dueNow,
      dueToday,
      dueThisWeek,
      newCards,
      perTopic: perTopicList.map((p) => ({
        ...p,
        retention: retentionByTopic.get(p.topicId) ?? null,
      })),
      nextDue,
      forecast14d: forecast,
    })
  }),
)

reviewsRouter.get(
  '/new',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const limit = z.coerce.number().int().min(1).max(100).default(20).parse(req.query.limit)
    const topicId = typeof req.query.topicId === 'string' ? z.string().uuid().parse(req.query.topicId) : null

    let newQuery = supabaseAdmin
      .from('review_items')
      .select(
        `*,
        flashcards (front, back, source_page, source_kind),
        topics (name),
        documents (name)`,
      )
      .eq('user_id', userId)
      .eq('kind', 'flashcard')
      .is('last_rating', null)
      .order('created_at', { ascending: true })
      .limit(limit)
    if (topicId) newQuery = newQuery.eq('topic_id', topicId)
    const { data: items, error } = await newQuery
    if (error) throw new HttpError(500, error.message)

    const news = (items ?? []).map((item: any) => {
      const flashcard = firstOf(item.flashcards)
      const topic = firstOf(item.topics)
      const document = firstOf(item.documents)
      const topicName = topic?.name ?? 'Topic'
      const sourceLabel = sourceLabelOf(document?.name, flashcard?.source_page ?? null, topicName)

      return {
        id: item.id,
        kind: item.kind,
        topicId: item.topic_id,
        topicName,
        sourceLabel,
        front: flashcard?.front ?? null,
        back: flashcard?.back ?? null,
        question: null,
        options: null,
        correctIndex: null,
        referenceAnswer: null,
        explanation: null,
        sourcePage: flashcard?.source_page ?? null,
        sourceKind: flashcard?.source_kind ?? null,
        dueAt: item.due_at,
        lastRating: item.last_rating,
        intervalDays: item.interval_days,
        ease: item.ease,
        repetitions: item.repetitions,
        intervalPreviews: intervalPreviews(item),
      }
    });

    res.json({ newCards: news })
  }),
)

reviewsRouter.post(
  '/:id/rate',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const itemId = z.string().uuid().parse(req.params.id)
    const { rating, answer } = rateSchema.parse(req.body)

    const { data: item, error: itemError } = await supabaseAdmin
      .from('review_items')
      .select(
        `*,
        questions (id, type, options, correct_index),
        flashcards (id)`,
      )
      .eq('id', itemId)
      .eq('user_id', userId)
      .maybeSingle()
    if (itemError) throw new HttpError(500, itemError.message)
    if (!item) throw new HttpError(404, 'Review item not found.')

    let correct: boolean | null = null
    let effectiveRating: ReviewRating = rating

    if (item.kind === 'question') {
      const question = firstOf(item.questions)
      if (question && answer != null && answer !== '') {
        if (question.type === 'mcq') {
          const selected = resolveMcqSelection(answer, question.options ?? null)
          correct =
            selected != null &&
            question.correct_index != null &&
            selected === question.correct_index
          if (!correct) {
            effectiveRating = 'forgot'
          } else if (effectiveRating === 'easy') {
            effectiveRating = 'easy'
          } else {
            effectiveRating =
              effectiveRating === 'hard' || effectiveRating === 'good'
                ? effectiveRating
                : 'good'
          }
        } else {
          correct = null
        }
      } else {
        correct = null
      }
    }

    const input: ScheduleInput = {
      ease: item.ease,
      intervalDays: item.interval_days,
      repetitions: item.repetitions,
      lapses: item.lapses,
      rating: effectiveRating,
      now: () => Date.now(),
    }
    const schedule = scheduleReview(input)

    const reviewedAt = new Date().toISOString()
    const { error: updateError } = await supabaseAdmin
      .from('review_items')
      .update({
        ease: schedule.ease,
        interval_days: schedule.intervalDays,
        repetitions: schedule.repetitions,
        lapses: schedule.lapses,
        due_at: schedule.dueAt,
        last_rating: schedule.lastRating,
        last_reviewed_at: reviewedAt,
      })
      .eq('id', itemId)
    if (updateError) throw new HttpError(500, updateError.message)

    const { error: logError } = await supabaseAdmin.from('review_log').insert({
      user_id: userId,
      review_item_id: itemId,
      topic_id: item.topic_id,
      rating: effectiveRating,
      interval_before: item.interval_days,
      interval_after: schedule.intervalDays,
      reviewed_at: reviewedAt,
      correct,
    })
    if (logError) throw new HttpError(500, logError.message)

    const { data: updated, error: updatedError } = await supabaseAdmin
      .from('review_items')
      .select('*')
      .eq('id', itemId)
      .single()
    if (updatedError || !updated) throw new HttpError(500, 'Could not reload review item.')

    res.json({
      item: updated,
      correct,
      schedule: {
        ease: schedule.ease,
        intervalDays: schedule.intervalDays,
        repetitions: schedule.repetitions,
        dueAt: schedule.dueAt,
      },
    })
  }),
)

reviewsRouter.post(
  '/:id/undo',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const itemId = z.string().uuid().parse(req.params.id)

    const { data: item, error: itemError } = await supabaseAdmin
      .from('review_items')
      .select('*')
      .eq('id', itemId)
      .eq('user_id', userId)
      .maybeSingle()
    if (itemError) throw new HttpError(500, itemError.message)
    if (!item) throw new HttpError(404, 'Review item not found.')

    const { data: logRows, error: logError } = await supabaseAdmin
      .from('review_log')
      .select('rating, interval_before, interval_after, reviewed_at, correct')
      .eq('review_item_id', itemId)
      .order('reviewed_at', { ascending: true })
    if (logError) throw new HttpError(500, logError.message)

    const logs = (logRows ?? []) as { rating: string; interval_before: number | null; interval_after: number | null; reviewed_at: string; correct: boolean | null }[]
    const last = logs[logs.length - 1]
    if (!last) throw new HttpError(409, 'No rating to undo.')

    const MIN_EASE = 1.3
    const MAX_EASE = 3.0

    // Reverse the ease adjustment applied by the last rating.
    let previousEase = item.ease
    if (last.rating === 'forgot') previousEase = Math.min(MAX_EASE, item.ease + 0.2)
    else if (last.rating === 'hard') previousEase = Math.min(MAX_EASE, item.ease + 0.15)
    else if (last.rating === 'easy') previousEase = Math.max(MIN_EASE, item.ease - 0.15)

    let previousReps = item.repetitions
    let previousLapses = item.lapses
    if (last.rating === 'forgot') {
      previousReps = 0
      previousLapses = Math.max(0, item.lapses - 1)
    } else {
      previousReps = Math.max(0, item.repetitions - 1)
    }

    // Previous due time: the previous log entry's scheduled due time, or the
    // item's creation plus one day for the first ever rating of a new card.
    const previousEntry = logs[logs.length - 2]
    let previousDueAt: string
    if (previousEntry) {
      previousDueAt = new Date(new Date(previousEntry.reviewed_at).getTime() + (Number(previousEntry.interval_after) ?? 0) * DAY_MS).toISOString()
    } else {
      previousDueAt = new Date(new Date(item.created_at).getTime() + DAY_MS).toISOString()
    }

    const { error: updateError } = await supabaseAdmin
      .from('review_items')
      .update({
        ease: Number(previousEase.toFixed(2)),
        interval_days: Number(last.interval_before ?? 0),
        repetitions: previousReps,
        lapses: previousLapses,
        due_at: previousDueAt,
        last_rating: null,
        last_reviewed_at: null,
      })
      .eq('id', itemId)
    if (updateError) throw new HttpError(500, updateError.message)

    const { data: updated, error: updatedError } = await supabaseAdmin
      .from('review_items')
      .select('*')
      .eq('id', itemId)
      .single()
    if (updatedError || !updated) throw new HttpError(500, 'Could not reload review item.')

    res.json({
      item: updated,
      schedule: {
        ease: updated.ease,
        intervalDays: updated.interval_days,
        repetitions: updated.repetitions,
        dueAt: updated.due_at,
      },
    })
  }),
)

reviewsRouter.post(
  '/quiz',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { limit: quizLimit } = quizSchema.parse(req.body)
    const now = new Date().toISOString()

    const { data: dueItems, error: dueError } = await supabaseAdmin
      .from('review_items')
      .select('id, question_id, topic_id')
      .eq('user_id', userId)
      .eq('kind', 'question')
      .lte('due_at', now)
      .order('due_at', { ascending: true })
    if (dueError) throw new HttpError(500, dueError.message)

    const dueQuestionItems = (dueItems ?? []) as { id: string; question_id: string | null; topic_id: string }[]

    const dueTopicIds = Array.from(new Set(dueQuestionItems.map((i) => i.topic_id)))
    let bankCandidates: { id: string; topic_id: string }[] = []
    if (dueTopicIds.length > 0) {
      const { data: bankRows, error: bankError } = await supabaseAdmin
        .from('questions')
        .select('id, topic_id')
        .eq('user_id', userId)
        .eq('is_bank', true)
        .is('quiz_id', null)
        .in('topic_id', dueTopicIds)
      if (bankError) throw new HttpError(500, bankError.message)
      bankCandidates = (bankRows ?? []).map((b: any) => ({ id: b.id, topic_id: b.topic_id }))
    }

    const selected: { reviewItemId: string | null; questionId: string; topicId: string }[] = []
    for (const item of dueQuestionItems) {
      if (item.question_id && selected.length < quizLimit) {
        selected.push({ reviewItemId: item.id, questionId: item.question_id, topicId: item.topic_id })
      }
    }
    for (const cand of bankCandidates) {
      if (selected.length >= quizLimit) break
      if (selected.some((s) => s.questionId === cand.id)) continue
      selected.push({ reviewItemId: null, questionId: cand.id, topicId: cand.topic_id })
    }

    if (selected.length === 0) {
      res.json({ quizId: null, questions: [] })
      return
    }

    const questionIds = selected.map((s) => s.questionId)
    const { data: questions, error: qError } = await supabaseAdmin
      .from('questions')
      .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, topic_id')
      .in('id', questionIds)
      .order('position', { ascending: true })
    if (qError) throw new HttpError(500, qError.message)

    const topicIds = Array.from(new Set(selected.map((s) => s.topicId)))
    const { data: topicRows, error: tError } = await supabaseAdmin
      .from('topics')
      .select('id, name')
      .in('id', topicIds)
    if (tError) throw new HttpError(500, tError.message)
    const topicNames = new Map(
      (topicRows ?? []).map((t: { id: string; name: string }) => [t.id, t.name]),
    )

    const byId = new Map(
      (questions ?? []).map((q: any) => [q.id, q]),
    )

    const quizQuestions = selected
      .map((s) => {
        const q = byId.get(s.questionId)
        if (!q) return null
        return {
          id: s.reviewItemId ?? q.id,
          kind: 'question',
          question: q.question,
          options: q.options ?? null,
          correctIndex: q.correct_index ?? null,
          referenceAnswer: q.reference_answer ?? '',
          explanation: q.explanation ?? '',
          sourcePage: q.source_page ?? null,
          topicId: s.topicId,
          topicName: topicNames.get(s.topicId) ?? 'Topic',
          reviewItemId: s.reviewItemId,
          questionId: q.id,
        }
      })
      .filter(Boolean)

    const { data: quiz, error: quizError } = await supabaseAdmin
      .from('quizzes')
      .insert({
        user_id: userId,
        document_id: null,
        topic_id: null,
        difficulty: 'medium',
      })
      .select('id')
      .single()
    if (quizError || !quiz) throw new HttpError(500, 'Could not create revision quiz.')

    res.json({
      quizId: quiz.id,
      questions: quizQuestions.map((q) => {
        const item = q!
        return {
          id: item.id,
          kind: item.kind,
          question: item.question,
          options: item.options,
          correctIndex: item.correctIndex,
          referenceAnswer: item.referenceAnswer,
          explanation: item.explanation,
          sourcePage: item.sourcePage,
          topicId: item.topicId,
          topicName: item.topicName,
          reviewItemId: item.reviewItemId,
          questionId: item.questionId,
        }
      }),
    })
  }),
)
