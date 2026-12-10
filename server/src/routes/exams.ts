import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { completeJson, withTimeout } from '../lib/llm'
import { resolveMcqSelection } from '../lib/mcq'
import { gradeShortAnswer, recomputeTopicStats, keywordOverlapScore } from '../lib/grading'
import { loadUserAnswerHistory, getTopicLevelState, saveTopicLevel } from '../lib/levels-data'
import { evaluateLevel, toLevel } from '../lib/levels'
import type { Level } from '../lib/levels'

export const examsRouter = Router()

const DAY_MS = 24 * 60 * 60 * 1000
const GRACE_MS = 10 * 1000
const SHORT_ANSWER_CAP_MS = 30 * 1000

interface DbQuestion {
  id: string
  quiz_id: string | null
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
  is_bank: boolean | null
}

interface StoredTopic {
  id: string
  name: string
  document_id: string
  summary: string | null
}

function documentKind(name: string): 'pdf' | 'pptx' {
  return name.toLowerCase().endsWith('.pptx') ? 'pptx' : 'pdf'
}

function serverPageLabel(docName: string | null, page: number | null): string {
  const kind = docName ? documentKind(docName) : 'pdf'
  const prefix = kind === 'pptx' ? 'Slide' : 'p.'
  const pageText = page != null ? String(page) : '?'
  return `${prefix} ${pageText}`
}

const planSchema = z.object({
  title: z.string().min(1).max(200),
  examDate: z.string().optional().nullable(),
  prepHoursPerWeek: z.number().min(0).max(168).optional().nullable(),
  documentIds: z.array(z.string().uuid()).min(1),
  topicIds: z.array(z.string().uuid()).min(1),
  questionCount: z.number().int().refine(
    (v) => [10, 20, 30, 40].includes(v),
    { message: 'questionCount must be 10, 20, 30, or 40' },
  ),
  durationMinutes: z.number().int().min(15).max(180).default(45),
  difficulty: z.enum(['easy', 'mixed', 'hard']).default('mixed'),
})

examsRouter.post(
  '/plan',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const input = planSchema.parse(req.body)

    const { data: documents, error: docError } = await supabaseAdmin
      .from('documents')
      .select('id, name')
      .eq('user_id', userId)
      .in('id', input.documentIds)
    if (docError) throw new HttpError(500, docError.message)
    if ((documents ?? []).length !== input.documentIds.length) {
      throw new HttpError(404, 'One or more documents not found.')
    }

    const { data: topics, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, name, document_id')
      .eq('user_id', userId)
      .in('id', input.topicIds)
    if (topicError) throw new HttpError(500, topicError.message)
    if ((topics ?? []).length !== input.topicIds.length) {
      throw new HttpError(404, 'One or more topics not found.')
    }

    const docIdSet = new Set(input.documentIds)
    for (const topic of topics ?? []) {
      if (!docIdSet.has(topic.document_id)) {
        throw new HttpError(404, `Topic "${topic.name}" is not in the selected syllabus.`)
      }
    }

    const difficultyMix: Record<string, number> =
      input.difficulty === 'easy'
        ? { '1': 70, '2': 30, '3': 0 }
        : input.difficulty === 'hard'
          ? { '1': 0, '2': 30, '3': 70 }
          : { '1': 30, '2': 40, '3': 30 }

    const { data: plan, error: planError } = await supabaseAdmin
      .from('exam_plans')
      .insert({
        user_id: userId,
        title: input.title,
        exam_date: input.examDate ?? null,
        prep_hours_per_week: input.prepHoursPerWeek ?? null,
        duration_minutes: input.durationMinutes,
        question_count: input.questionCount,
        difficulty_mix: difficultyMix,
        topic_ids: input.topicIds,
        document_ids: input.documentIds,
      })
      .select('*')
      .single()
    if (planError || !plan) {
      throw new HttpError(500, planError?.message ?? 'Could not create exam plan.')
    }

    let timeline: {
      daysLeft: number
      hoursAvailable: number
      hoursNeeded: number
      enoughTime: boolean
      perTopic: { topicId: string; topicName: string; hours: number; weight: number }[]
      openMisconceptions: { topicId: string; topicName: string; count: number }[]
      dueReviewItems: number
    } | null = null

    if (input.examDate && input.prepHoursPerWeek != null && input.prepHoursPerWeek > 0) {
      const now = new Date()
      const exam = new Date(input.examDate as string)
      exam.setHours(0, 0, 0, 0)
      const daysLeft = Math.max(0, Math.ceil((exam.getTime() - now.getTime()) / DAY_MS))
      const hoursAvailable = daysLeft * input.prepHoursPerWeek

      const { data: statRows } = await supabaseAdmin
        .from('topic_stats')
        .select('topic_id, accuracy, questions_answered')
        .eq('user_id', userId)
        .in('topic_id', input.topicIds)
      const statMap = new Map<string, { accuracy: number; questions_answered: number }>()
      for (const row of (statRows ?? [])) {
        statMap.set(row.topic_id, {
          accuracy: Number(row.accuracy),
          questions_answered: Number(row.questions_answered),
        })
      }

      const topicWeight = (topicId: string): number => {
        const stat = statMap.get(topicId)
        if (!stat || stat.questions_answered < 3) return 1
        const acc = stat.accuracy * 100
        if (acc < 50) return 3
        if (acc < 75) return 2
        return 1
      }

      const totalWeight = input.topicIds.reduce((sum, id) => sum + topicWeight(id), 0)
      const hoursNeeded = Math.ceil((input.questionCount / 60) * input.durationMinutes)
      const enoughTime = daysLeft === 0 ? false : hoursAvailable >= hoursNeeded

      const perTopic = input.topicIds.map((topicId) => {
        const topic = (topics ?? []).find((t) => t.id === topicId)
        const weight = topicWeight(topicId)
        const hours = totalWeight > 0 ? (hoursAvailable * weight) / totalWeight : 0
        return {
          topicId,
          topicName: topic?.name ?? 'Topic',
          hours: Math.round(hours * 10) / 10,
          weight,
        }
      })

      const { data: misRows } = await supabaseAdmin
        .from('misconceptions')
        .select('id, topic_id, concept')
        .eq('user_id', userId)
        .in('topic_id', input.topicIds)
        .in('status', ['open', 'persisting'])
      const topicMap = new Map((topics ?? []).map((t) => [t.id, t.name]))
      const misByTopic = new Map<string, { topicId: string; topicName: string; count: number }>()
      for (const row of (misRows ?? [])) {
        const key = row.topic_id as string
        const entry = misByTopic.get(key) ?? {
          topicId: key,
          topicName: topicMap.get(key) ?? 'Topic',
          count: 0,
        }
        entry.count += 1
        misByTopic.set(key, entry)
      }

      const { data: reviewRows } = await supabaseAdmin
        .from('review_items')
        .select('id')
        .eq('user_id', userId)
        .in('topic_id', input.topicIds)
        .lte('due_at', new Date().toISOString())
      const dueReviewItems = (reviewRows ?? []).length

      timeline = {
        daysLeft,
        hoursAvailable,
        hoursNeeded,
        enoughTime,
        perTopic: perTopic.sort((a, b) => b.weight - a.weight),
        openMisconceptions: [...misByTopic.values()],
        dueReviewItems,
      }
    }

    res.json({ plan, timeline })
  }),
)

examsRouter.post(
  '/:planId/start',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const planId = z.string().uuid().parse(req.params.planId)

    const { data: plan, error: planError } = await supabaseAdmin
      .from('exam_plans')
      .select('*')
      .eq('id', planId)
      .eq('user_id', userId)
      .maybeSingle()
    if (planError) throw new HttpError(500, planError.message)
    if (!plan) throw new HttpError(404, 'Exam plan not found.')

    const {
      document_ids: documentIds,
      topic_ids: topicIds,
      question_count: questionCount,
      difficulty,
      duration_minutes: durationMinutes,
    } = plan as {
      document_ids: string[]
      topic_ids: string[]
      question_count: number
      difficulty: 'easy' | 'mixed' | 'hard'
      duration_minutes: number
    }

    const { data: topicRows, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, name, document_id')
      .eq('user_id', userId)
      .in('id', topicIds)
    if (topicError) throw new HttpError(500, topicError.message)
    const topics = (topicRows ?? []) as StoredTopic[]
    if (topics.length === 0) throw new HttpError(422, 'No topics in this plan.')

    const docIdSet = new Set(documentIds)
    const syllabusTopics = topics.filter((t) => docIdSet.has(t.document_id))

    const { data: statRows } = await supabaseAdmin
      .from('topic_stats')
      .select('topic_id, accuracy, questions_answered')
      .eq('user_id', userId)
      .in('topic_id', topicIds)
    const statMap = new Map<string, { accuracy: number; questions_answered: number }>()
    for (const row of (statRows ?? [])) {
      statMap.set(row.topic_id, {
        accuracy: Number(row.accuracy),
        questions_answered: Number(row.questions_answered),
      })
    }
    const topicWeight = (topicId: string): number => {
      const stat = statMap.get(topicId)
      if (!stat || stat.questions_answered < 3) return 1
      const acc = stat.accuracy * 100
      if (acc < 50) return 3
      if (acc < 75) return 2
      return 1
    }

    let allowedLevels: Level[]
    if (difficulty === 'easy') allowedLevels = [1, 2]
    else if (difficulty === 'hard') allowedLevels = [2, 3]
    else allowedLevels = [1, 2, 3]

    const mcqCount = Math.round((questionCount * 70) / 100)
    const shortCount = questionCount - mcqCount
    const typePlan: ('mcq' | 'short')[] = []
    for (let i = 0; i < mcqCount; i += 1) typePlan.push('mcq')
    for (let i = 0; i < shortCount; i += 1) typePlan.push('short')
    for (let i = typePlan.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[typePlan[i], typePlan[j]] = [typePlan[j], typePlan[i]]
    }

    const totalWeight = syllabusTopics.reduce((sum, t) => sum + topicWeight(t.id), 0)
    const topicQuestionCount = new Map<string, number>()
    let remaining = questionCount
    for (const topic of syllabusTopics) {
      const weight = topicWeight(topic.id)
      const share = totalWeight > 0 ? Math.round((questionCount * weight) / totalWeight) : Math.floor(questionCount / syllabusTopics.length)
      topicQuestionCount.set(topic.id, Math.max(1, Math.min(share, questionCount)))
      remaining -= topicQuestionCount.get(topic.id)!
    }
    const ordered = [...syllabusTopics].sort((a, b) => topicWeight(b.id) - topicWeight(a.id))
    let oi = 0
    while (remaining > 0) {
      const t = ordered[oi % ordered.length]
      topicQuestionCount.set(t.id, (topicQuestionCount.get(t.id) ?? 0) + 1)
      remaining -= 1
      oi += 1
    }

    const chunksByTopic = new Map<string, { content: string; page_start: number | null; page_end: number | null }[]>()
    for (const topic of syllabusTopics) {
      const { data: chunkRows } = await supabaseAdmin
        .from('chunks')
        .select('content, page_start, page_end')
        .eq('document_id', topic.document_id)
        .eq('topic_id', topic.id)
        .eq('user_id', userId)
        .order('chunk_index', { ascending: true })
        .limit(60)
      chunksByTopic.set(
        topic.id,
        (chunkRows ?? []).map((c: any) => ({ content: c.content, page_start: c.page_start, page_end: c.page_end })),
      )
    }

    const difficultyMix = (plan.difficulty_mix as Record<string, number>) ?? { '1': 30, '2': 40, '3': 30 }
    const pickLevel = (): Level => {
      const roll = Math.random() * 100
      let acc = 0
      for (const lvl of allowedLevels) {
        acc += difficultyMix[String(lvl)] ?? 0
        if (roll <= acc) return lvl as Level
      }
      return allowedLevels[allowedLevels.length - 1]
    }

    const qPlan: { topicId: string; level: Level; type: 'mcq' | 'short' }[] = []
    const typeIter = typePlan[Symbol.iterator]()
    for (const topic of syllabusTopics) {
      const count = topicQuestionCount.get(topic.id) ?? 0
      for (let i = 0; i < count; i += 1) {
        const next = typeIter.next()
        const type = next.done ? 'mcq' : next.value
        qPlan.push({ topicId: topic.id, level: pickLevel(), type })
      }
    }
    for (let i = qPlan.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[qPlan[i], qPlan[j]] = [qPlan[j], qPlan[i]]
    }

    const bankByTopicLevel = new Map<string, DbQuestion[]>()
    const neededByTopicLevel = new Map<string, number>()
    for (const qp of qPlan) {
      const key = `${qp.topicId}|${qp.level}`
      neededByTopicLevel.set(key, (neededByTopicLevel.get(key) ?? 0) + 1)
    }
    for (const key of Array.from(neededByTopicLevel.keys())) {
      const [topicId, levelStr] = key.split('|')
      const { data: rows } = await supabaseAdmin
        .from('questions')
        .select('id, question, type, options, correct_index, reference_answer, explanation, source_page, difficulty, topic_id')
        .eq('user_id', userId)
        .eq('topic_id', topicId)
        .eq('difficulty', Number(levelStr))
        .eq('is_bank', true)
        .is('quiz_id', null)
        .limit(neededByTopicLevel.get(key)!)
      bankByTopicLevel.set(key, (rows ?? []) as DbQuestion[])
    }

    const bankConsumed = new Map<string, number>()
    const serverQuestions: any[] = []
    const toGenerate: { topicId: string; level: Level; type: 'mcq' | 'short'; chunks: any[] }[] = []

    for (const qp of qPlan) {
      const key = `${qp.topicId}|${qp.level}`
      const bank = bankByTopicLevel.get(key) ?? []
      const consumed = bankConsumed.get(key) ?? 0
      if (consumed < bank.length) {
        const bq = bank[consumed]
        bankConsumed.set(key, consumed + 1)
        serverQuestions.push({
          id: bq.id,
          question: bq.question,
          type: bq.type,
          options: bq.type === 'mcq' ? bq.options : null,
          topicId: bq.topic_id,
          sourcePage: bq.source_page,
          difficulty: toLevel(bq.difficulty) ?? qp.level,
          correctIndex: bq.type === 'mcq' ? bq.correct_index : null,
          referenceAnswer: bq.reference_answer ?? '',
          explanation: bq.explanation ?? '',
        })
      } else {
        toGenerate.push({
          topicId: qp.topicId,
          level: qp.level,
          type: qp.type,
          chunks: chunksByTopic.get(qp.topicId) ?? [],
        })
      }
    }

    const generated: any[] = []
    if (toGenerate.length > 0) {
      const allChunks = toGenerate.flatMap((g) => g.chunks)
      const topicList = syllabusTopics.map((t) => `- ${t.id}: ${t.name}`).join('\n') || '(none)'
      const batchSize = 3
      const batches: { plan: Level[]; prompt: string; types: ('mcq' | 'short')[] }[] = []
      for (let i = 0; i < toGenerate.length; i += batchSize) {
        const slice = toGenerate.slice(i, i + batchSize)
        batches.push({
          plan: slice.map((g) => g.level),
          types: slice.map((g) => g.type),
          prompt: buildExamPrompt(
            slice.length,
            slice.map((g) => g.level),
            topicList,
            buildContext(allChunks),
            slice.map((g) => g.type),
          ),
        })
      }

      const results = await Promise.all(
        batches.map(({ prompt }) =>
          completeJson(
            [
              {
                role: 'system',
                content: 'You are an exam writer. Output strict JSON only, never prose or markdown fences.',
              },
              { role: 'user', content: prompt },
            ],
            z.object({
              questions: z.array(
                z.object({
                  question: z.string().min(5),
                  type: z.preprocess(
                    (val) => (val === 'short-answer' ? 'short' : val),
                    z.enum(['mcq', 'short']),
                  ),
                  options: z.array(z.string()).optional().nullable(),
                  correctIndex: z.number().int().min(0).optional().nullable(),
                  referenceAnswer: z.string().min(1),
                  explanation: z.string().min(1),
                  topicId: z.string().optional().nullable(),
                  sourcePage: z.number().int().min(1).optional().nullable(),
                  level: z.number().int().min(1).max(3).optional().nullable(),
                }),
              ),
            }),
            { temperature: 0.2, maxTokens: 2000, timeoutMs: 25_000, preferFast: true },
          ),
        ),
      )

      let gi = 0
      outer: for (const result of results) {
        for (const raw of result.questions) {
          if (gi >= toGenerate.length) break outer
          const target = toGenerate[gi]
          gi += 1
          const topicId =
            raw.topicId && syllabusTopics.some((t) => t.id === raw.topicId) ? raw.topicId : target.topicId
          const level = toLevel(raw.level) ?? target.level
          if (raw.type === 'mcq') {
            const options = normalizeOptions(raw.options)
            if (!options) continue
            const correctIndex = raw.correctIndex
            if (correctIndex == null || correctIndex < 0 || correctIndex >= 4 || !options[correctIndex]) continue
            generated.push({
              id: crypto.randomUUID(),
              question: raw.question.trim(),
              type: 'mcq',
              options,
              topicId,
              sourcePage: raw.sourcePage ?? null,
              difficulty: level,
              correctIndex,
              referenceAnswer: raw.referenceAnswer.trim(),
              explanation: raw.explanation.trim(),
            })
          } else {
            generated.push({
              id: crypto.randomUUID(),
              question: raw.question.trim(),
              type: 'short',
              options: null,
              topicId,
              sourcePage: raw.sourcePage ?? null,
              difficulty: level,
              correctIndex: null,
              referenceAnswer: raw.referenceAnswer.trim(),
              explanation: raw.explanation.trim(),
            })
          }
        }
      }
    }

    const allServerQuestions = [...serverQuestions, ...generated].slice(0, questionCount)

    const deadlineAt = new Date(Date.now() + durationMinutes * 60 * 1000).toISOString()
    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('exam_attempts')
      .insert({
        user_id: userId,
        plan_id: planId,
        title: plan.title,
        status: 'in_progress',
        started_at: new Date().toISOString(),
        deadline_at: deadlineAt,
        questions: allServerQuestions,
      })
      .select('id, started_at, deadline_at')
      .single()
    if (attemptError || !attempt) {
      throw new HttpError(500, attemptError?.message ?? 'Could not start exam attempt.')
    }

    const clientQuestions = allServerQuestions.map((q) => ({
      id: q.id,
      question: q.question,
      type: q.type,
      options: q.options,
      topicId: q.topicId,
      sourcePage: q.sourcePage,
      difficulty: q.difficulty,
    }))

    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()

    let closed = false
    req.on('close', () => { closed = true })

    const send = (payload: unknown) => {
      if (!closed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
    }

    for (let i = 0; i < clientQuestions.length; i += 1) {
      if (closed) break
      send({ type: 'question', question: clientQuestions[i], index: i })
    }

    if (!closed) {
      send({ type: 'done', attemptId: attempt.id, deadlineAt, questionCount: clientQuestions.length })
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }),
)

const answerSchema = z.object({
  questionRef: z.string().min(1),
  answer: z.string().max(4000).default(''),
  timeSpentSeconds: z.number().int().min(0).max(3600).optional().nullable(),
})

examsRouter.post(
  '/attempts/:attemptId/answer',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const attemptId = z.string().uuid().parse(req.params.attemptId)
    const { questionRef, answer, timeSpentSeconds } = answerSchema.parse(req.body)

    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('exam_attempts')
      .select('id, user_id, deadline_at, status, questions')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle()
    if (attemptError) throw new HttpError(500, attemptError.message)
    if (!attempt) throw new HttpError(404, 'Attempt not found.')
    if (attempt.status !== 'in_progress') throw new HttpError(409, 'This exam is no longer in progress.')

    const deadline = new Date(attempt.deadline_at as string).getTime()
    if (Date.now() > deadline + GRACE_MS) {
      throw new HttpError(410, 'The exam deadline has passed. Answers can no longer be saved.')
    }

    const questions = (attempt.questions as any[]) ?? []
    const question = questions.find((q) => q.id === questionRef)
    if (!question) throw new HttpError(404, 'Question not found in this exam.')

    const { data: existing } = await supabaseAdmin
      .from('exam_answers')
      .select('id')
      .eq('attempt_id', attemptId)
      .eq('question_ref', questionRef)
      .eq('user_id', userId)
      .maybeSingle()

    const answerRow: any = {
      user_id: userId,
      attempt_id: attemptId,
      question_ref: questionRef,
      topic_id: question.topicId ?? null,
      question_type: question.type,
      difficulty: typeof question.difficulty === 'number' ? question.difficulty : null,
      answer: answer || null,
      time_spent_seconds: timeSpentSeconds ?? null,
    }

    if (existing) {
      const { error: updError } = await supabaseAdmin
        .from('exam_answers')
        .update(answerRow)
        .eq('id', existing.id)
        .eq('user_id', userId)
      if (updError) throw new HttpError(500, updError.message)
    } else {
      const { error: insError } = await supabaseAdmin.from('exam_answers').insert(answerRow)
      if (insError) throw new HttpError(500, insError.message)
    }

    res.json({ ok: true, questionRef, savedAt: new Date().toISOString() })
  }),
)

examsRouter.post(
  '/attempts/:attemptId/submit',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const attemptId = z.string().uuid().parse(req.params.attemptId)

    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('exam_attempts')
      .select('id, user_id, deadline_at, status, questions, plan_id, title, started_at')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle()
    if (attemptError) throw new HttpError(500, attemptError.message)
    if (!attempt) throw new HttpError(404, 'Attempt not found.')
    if (attempt.status === 'submitted') throw new HttpError(409, 'This exam has already been submitted.')

    const { data: plan, error: planError } = await supabaseAdmin
      .from('exam_plans')
      .select('duration_minutes, exam_date, prep_hours_per_week, topic_ids, document_ids')
      .eq('id', attempt.plan_id)
      .eq('user_id', userId)
      .maybeSingle()
    if (planError) throw new HttpError(500, planError.message)

    const deadline = new Date(attempt.deadline_at as string).getTime()
    const now = Date.now()
    const pastGrace = now > deadline + GRACE_MS

    const questions = (attempt.questions as any[]) ?? []

    const { data: answerRows, error: answerError } = await supabaseAdmin
      .from('exam_answers')
      .select('*')
      .eq('attempt_id', attemptId)
      .eq('user_id', userId)
    if (answerError) throw new HttpError(500, answerError.message)

    const savedByRef = new Map((answerRows ?? []).map((a) => [a.question_ref, a]))

    const shortAnswers = questions.filter((q) => q.type === 'short')
    const shortGrades = await Promise.all(
      shortAnswers.map(async (q) => {
        const saved = savedByRef.get(q.id)
        const answerText = ((saved?.answer as string | null) ?? '').trim()
        if (!answerText) {
          return { questionRef: q.id, score: 0, feedback: 'No answer given.', approximate: false, correct: false }
        }
        try {
          const grade = await withTimeout(
            gradeShortAnswer(q.question, q.referenceAnswer ?? '', answerText),
            SHORT_ANSWER_CAP_MS,
          )
          return { questionRef: q.id, score: grade.score * 2, feedback: grade.feedback, approximate: false, correct: grade.score >= 0.75 }
        } catch {
          const overlap = keywordOverlapScore(q.referenceAnswer ?? '', answerText)
          const score = overlap * 2
          return {
            questionRef: q.id,
            score,
            feedback: `Approximate grading (AI grader unavailable). ${overlap >= 0.75 ? 'Covers the key ideas.' : overlap > 0 ? 'Partially covers the key ideas.' : 'Does not cover the key ideas.'}`,
            approximate: true,
            correct: score >= 1.5,
          }
        }
      }),
    )
    const shortGradeMap = new Map(shortGrades.map((g) => [g.questionRef, g]))

    const results: any[] = []
    let totalScore = 0
    let maxScore = 0

    for (const q of questions) {
      const max = q.type === 'mcq' ? 1 : 2
      maxScore += max
      const saved = savedByRef.get(q.id)
      const answerText = ((saved?.answer as string | null) ?? '').trim()

      let score = 0
      let correct = false
      let feedback = ''
      let approximate = false

      if (!answerText) {
        feedback = 'No answer given.'
      } else if (q.type === 'mcq') {
        const selected = resolveMcqSelection(answerText, q.options ?? null)
        correct = selected != null && q.correctIndex != null && selected === q.correctIndex
        score = correct ? 1 : 0
        feedback = correct ? 'Correct.' : 'That option is not the best answer.'
      } else {
        const grade = shortGradeMap.get(q.id)!
        score = grade.score
        correct = grade.correct
        feedback = grade.feedback
        approximate = grade.approximate
      }

      totalScore += score
      results.push({
        questionRef: q.id,
        question: q.question,
        type: q.type,
        topicId: q.topicId,
        difficulty: q.difficulty,
        answer: answerText,
        correct,
        score,
        maxScore: max,
        feedback,
        approximate,
        correctAnswer:
          q.type === 'mcq' && q.options && q.correctIndex != null
            ? q.options[q.correctIndex]
            : q.referenceAnswer ?? '',
        explanation: q.explanation ?? '',
        sourceLabel: serverPageLabel(planTitleDocName(attempt.title as string), q.sourcePage),
        timeSpentSeconds: saved?.time_spent_seconds ?? null,
        savedAt: saved?.created_at ?? null,
      })
    }

    const percentage = maxScore > 0 ? totalScore / maxScore : 0
    const status: 'submitted' | 'expired' = pastGrace ? 'expired' : 'submitted'

    const report = buildExamReport({
      questions,
      results,
      totalScore,
      maxScore,
      percentage,
      durationMinutes: plan?.duration_minutes ?? 45,
      startedAt: attempt.started_at as string,
      submittedAt: new Date().toISOString(),
      examDate: (plan?.exam_date as string | null) ?? null,
      prepHoursPerWeek: (plan?.prep_hours_per_week as number | null) ?? null,
    })

    const attemptUpdate: any = {
      status,
      submitted_at: new Date().toISOString(),
      duration_seconds: Math.round((now - new Date(attempt.started_at as string).getTime()) / 1000),
      score: totalScore,
      max_score: maxScore,
      percentage,
      report,
    }

    const { data: updated, error: updError } = await supabaseAdmin
      .from('exam_attempts')
      .update(attemptUpdate)
      .eq('id', attemptId)
      .eq('user_id', userId)
      .select('id')
      .single()
    if (updError || !updated) {
      throw new HttpError(500, updError?.message ?? 'Could not submit exam.')
    }

    // Feed the platform: topic_stats, review items for wrong answers, levels.
    try {
      const topicIdsTouched = new Set<string>()
      for (const result of results) {
        if (result.topicId) topicIdsTouched.add(result.topicId)
        if (!result.correct && result.topicId) {
          await supabaseAdmin.from('review_items').insert({
            user_id: userId,
            topic_id: result.topicId,
            document_id: (plan?.document_ids as string[] | null)?.[0] ?? null,
            flashcard_id: null,
            question_id: null,
            kind: 'question',
            ease: 2.5,
            interval_days: 0,
            repetitions: 0,
            lapses: 0,
            due_at: new Date(Date.now() + DAY_MS).toISOString(),
            last_rating: null,
            last_reviewed_at: null,
          })
        }
      }
      const [history] = await Promise.all([loadUserAnswerHistory(userId)])
      for (const topicId of topicIdsTouched) {
        await recomputeTopicStats(userId, topicId).catch(() => {})
        const state = await getTopicLevelState(userId, topicId)
        const topicResults = results.filter((r) => r.topicId === topicId)
        const newAnswerCount = topicResults.filter((r) => r.answer.trim().length > 0).length
        const { data: misRows } = await supabaseAdmin
          .from('misconceptions')
          .select('id')
          .eq('user_id', userId)
          .eq('topic_id', topicId)
          .in('status', ['open', 'persisting'])
        const decision = evaluateLevel({
          state,
          history: history.get(topicId) ?? [],
          newAnswerCount,
          hasOpenMisconception: ((misRows ?? []).length > 0),
          now: Date.now(),
        })
        await saveTopicLevel(userId, topicId, {
          level: decision.level,
          answersSinceChange: decision.answersSinceChange,
          lastChange: decision.change,
          reason: decision.reason,
          changed: decision.change !== 'none',
        })
      }
    } catch (feedError) {
      console.error('[exams] platform feed failed:', feedError)
    }

    const clientResults = results.map((r) => ({
      questionRef: r.questionRef,
      question: r.question,
      type: r.type,
      topicId: r.topicId,
      difficulty: r.difficulty,
      answer: r.answer,
      correct: r.correct,
      score: r.score,
      maxScore: r.maxScore,
      feedback: r.feedback,
      approximate: r.approximate,
      sourceLabel: r.sourceLabel,
      timeSpentSeconds: r.timeSpentSeconds,
    }))

    res.json({
      attemptId: updated.id,
      status,
      score: totalScore,
      maxScore,
      percentage,
      report,
      results: clientResults,
    })
  }),
)

examsRouter.get(
  '/attempts/:attemptId',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const attemptId = z.string().uuid().parse(req.params.attemptId)

    const { data: attempt, error: attemptError } = await supabaseAdmin
      .from('exam_attempts')
      .select('*')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle()
    if (attemptError) throw new HttpError(500, attemptError.message)
    if (!attempt) throw new HttpError(404, 'Attempt not found.')

    const questions = (attempt.questions as any[]) ?? []
    const clientQuestions = questions.map((q) => ({
      id: q.id,
      question: q.question,
      type: q.type,
      options: q.options,
      topicId: q.topicId,
      sourcePage: q.sourcePage,
      difficulty: q.difficulty,
    }))

    const { data: answerRows } = await supabaseAdmin
      .from('exam_answers')
      .select('*')
      .eq('attempt_id', attemptId)
      .eq('user_id', userId)

    res.json({
      attempt: {
        id: attempt.id,
        planId: attempt.plan_id,
        title: attempt.title,
        status: attempt.status,
        startedAt: attempt.started_at,
        deadlineAt: attempt.deadline_at,
        submittedAt: attempt.submitted_at,
        durationSeconds: attempt.duration_seconds,
        score: attempt.score,
        maxScore: attempt.max_score,
        percentage: attempt.percentage,
      },
      questions: clientQuestions,
      answers: (answerRows ?? []).map((a) => ({
        questionRef: a.question_ref,
        answer: a.answer,
        correct: a.correct,
        score: a.score,
        feedback: a.feedback,
        timeSpentSeconds: a.time_spent_seconds,
      })),
      report: attempt.report,
    })
  }),
)

examsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)

    const [plansRes, attemptsRes] = await Promise.all([
      supabaseAdmin
        .from('exam_plans')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('exam_attempts')
        .select('id, plan_id, title, status, started_at, deadline_at, submitted_at, duration_seconds, score, max_score, percentage, report')
        .eq('user_id', userId)
        .order('started_at', { ascending: false }),
    ])
    if (plansRes.error) throw new HttpError(500, plansRes.error.message)
    if (attemptsRes.error) throw new HttpError(500, attemptsRes.error.message)

    res.json({
      plans: plansRes.data ?? [],
      attempts: (attemptsRes.data ?? []).map((a) => ({
        id: a.id,
        planId: a.plan_id,
        title: a.title,
        status: a.status,
        startedAt: a.started_at,
        deadlineAt: a.deadline_at,
        submittedAt: a.submitted_at,
        durationSeconds: a.duration_seconds,
        score: a.score,
        maxScore: a.max_score,
        percentage: a.percentage,
      })),
    })
  }),
)

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function normalizeOptions(options: string[] | null | undefined): string[] | null {
  if (!Array.isArray(options) || options.length !== 4) return null
  const trimmed = options.map((o) => o.trim())
  if (trimmed.some((o) => o.length === 0)) return null
  const distinct = new Set(trimmed.map((o) => o.toLowerCase()))
  if (distinct.size !== 4) return null
  return trimmed
}

function buildContext(chunks: { content: string; page_start: number | null; page_end: number | null }[]): string {
  const MAX_CONTEXT_WORDS = 1500
  const lines: string[] = []
  let total = 0
  for (const chunk of chunks) {
    const pageLabel =
      chunk.page_end && chunk.page_end !== chunk.page_start
        ? `p.${chunk.page_start}-${chunk.page_end}`
        : `p.${chunk.page_start}`
    const line = `[${pageLabel}] ${chunk.content}`
    const words = line.trim().split(/\s+/).filter(Boolean).length
    if (total > 0 && total + words > MAX_CONTEXT_WORDS) break
    lines.push(line)
    total += words
  }
  return lines.join('\n\n')
}

function buildExamPrompt(
  batchSize: number,
  levels: Level[],
  topicList: string,
  context: string,
  types: ('mcq' | 'short')[],
): string {
  const LEVEL_DEFINITIONS = [
    'Level definitions:',
    '1 = Foundation: recall and definitions, simple wording.',
    '2 = Core: understanding and application.',
    '3 = Challenge: comparison, edge cases, multi-step reasoning.',
  ]
  const planLines = levels.map((level, index) => `- Question ${index + 1}: level ${level}, type ${types[index]}.`)
  return [
    `Generate exactly ${batchSize} exam questions from the context below.`,
    ...LEVEL_DEFINITIONS,
    'Write each question at the exact level and type assigned below.',
    'Rules:',
    '- Every question must be answerable from the context only.',
    '- MCQ questions need exactly 4 options and one correctIndex from 0 to 3.',
    '- Short questions need a concise referenceAnswer.',
    '- Every question needs a referenceAnswer, explanation, sourcePage, and level (1-3).',
    '- topicId must be one of the topic ids listed below.',
    '- Ground each question in a specific source page.',
    '',
    'Question plan for this batch:',
    ...planLines,
    'Return ONLY JSON:',
    '{"questions":[{"question":"...","type":"mcq","options":["a","b","c","d"],"correctIndex":0,',
    '"referenceAnswer":"...","explanation":"...","topicId":"<uuid>","sourcePage":3,"level":2}]}',
    '',
    'TOPICS:',
    topicList,
    '',
    'CONTEXT:',
    context,
  ].join('\n')
}

interface BuildExamReportInput {
  questions: any[]
  results: any[]
  totalScore: number
  maxScore: number
  percentage: number
  durationMinutes: number
  startedAt: string
  submittedAt: string
  examDate: string | null
  prepHoursPerWeek: number | null
}

function buildExamReport(input: BuildExamReportInput): any {
  const {
    questions,
    results,
    totalScore,
    maxScore,
    percentage,
    durationMinutes,
    startedAt,
    submittedAt,
    examDate,
    prepHoursPerWeek,
  } = input
  const resultByRef = new Map(results.map((r) => [r.questionRef, r]))

  const timeUsed = Math.round((new Date(submittedAt).getTime() - new Date(startedAt).getTime()) / 1000)
  const timeAllowed = durationMinutes * 60

  const byTopic = new Map<string, { total: number; correct: number; score: number; max: number }>()
  for (const q of questions) {
    if (!q.topicId) continue
    const r = resultByRef.get(q.id)
    if (!r) continue
    const entry = byTopic.get(q.topicId) ?? { total: 0, correct: 0, score: 0, max: 0 }
    entry.total += 1
    if (r.correct) entry.correct += 1
    entry.score += r.score
    entry.max += r.maxScore
    byTopic.set(q.topicId, entry)
  }
  const perTopic = [...byTopic.entries()].map(([topicId, entry]) => ({
    topicId,
    topicName: 'Topic',
    accuracy: entry.total > 0 ? entry.correct / entry.total : 0,
    score: entry.score,
    maxScore: entry.max,
    percentage: entry.max > 0 ? entry.score / entry.max : 0,
  }))

  const byDiff = new Map<number, { total: number; correct: number }>()
  for (const q of questions) {
    const r = resultByRef.get(q.id)
    if (!r) continue
    const lvl = q.difficulty ?? 2
    const entry = byDiff.get(lvl) ?? { total: 0, correct: 0 }
    entry.total += 1
    if (r.correct) entry.correct += 1
    byDiff.set(lvl, entry)
  }
  const perDifficulty = [...byDiff.entries()].map(([level, entry]) => ({
    level,
    accuracy: entry.total > 0 ? entry.correct / entry.total : 0,
    total: entry.total,
  }))

  const weakSections = perTopic.filter((t) => t.percentage < 0.5).sort((a, b) => a.percentage - b.percentage)
  const reviseList = perTopic
    .filter((t) => t.percentage < 0.75)
    .sort((a, b) => a.percentage - b.percentage)
    .map((t) => ({
      topicId: t.topicId,
      topicName: t.topicName,
      percentage: t.percentage,
      suggestedHours:
        prepHoursPerWeek != null ? Math.round((prepHoursPerWeek * (1 - t.percentage)) * 10) / 10 : null,
    }))

  const questionReview = questions.map((q) => {
    const r = resultByRef.get(q.id)
    if (!r) return null
    return {
      questionRef: q.id,
      question: q.question,
      type: q.type,
      topicId: q.topicId,
      difficulty: q.difficulty,
      studentAnswer: r.answer,
      correct: r.correct,
      score: r.score,
      maxScore: r.maxScore,
      feedback: r.feedback,
      approximate: r.approximate,
      correctAnswer: r.correctAnswer,
      explanation: r.explanation,
      sourceLabel: r.sourceLabel,
      timeSpentSeconds: r.timeSpentSeconds,
    }
  }).filter(Boolean)

  return {
    total: totalScore,
    maxScore,
    percentage,
    timeUsedSeconds: timeUsed,
    timeAllowedSeconds: timeAllowed,
    timePercentage: timeAllowed > 0 ? Math.min(100, Math.round((timeUsed / timeAllowed) * 100)) : 0,
    perTopic,
    perDifficulty,
    weakSections,
    reviseList,
    questionReview,
    trend: { previousExams: 0, trend: 'steady' as const, change: 0 },
    openMisconceptions: [],
    overdueReviews: [],
    suggestedHours:
      examDate && prepHoursPerWeek != null ? Math.round(prepHoursPerWeek * (1 - percentage) * 10) / 10 : null,
  }
}

function planTitleDocName(title: string): string {
  return title
}
