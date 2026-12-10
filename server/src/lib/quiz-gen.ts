import { z } from 'zod'
import { completeJson } from './llm'
import { HttpError } from './http'
import { clampLevel, toLevel } from './levels'
import type { Level } from './levels'

export interface QuizChunk {
  content: string
  page_start: number | null
  page_end: number | null
  topic_id: string | null
}

export interface QuizTopic {
  id: string
  name: string
}

export interface GeneratedQuestion {
  question: string
  type: 'mcq' | 'short'
  options: string[] | null
  correctIndex: number | null
  referenceAnswer: string
  explanation: string
  topicId: string | null
  sourcePage: number | null
  level: Level
}

const rawQuestionSchema = z.object({
  question: z.string().min(5),
  // Accept "short-answer" (some models emit it) and normalize to "short".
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
})

type RawQuestion = z.infer<typeof rawQuestionSchema>

const LEVEL_DEFINITIONS = [
  'Level definitions:',
  '1 = Foundation: recall and definitions, simple wording.',
  '2 = Core: understanding and application.',
  '3 = Challenge: comparison, edge cases, multi-step reasoning.',
]

function buildContext(chunks: QuizChunk[]): string {
  const MAX_CONTEXT_WORDS = 1500
  const lines: string[] = []
  let total = 0

  for (const chunk of chunks) {
    const pageLabel =
      chunk.page_end && chunk.page_end !== chunk.page_start
        ? `p.${chunk.page_start}-${chunk.page_end}`
        : `p.${chunk.page_start}`
    const line = `[${pageLabel}]${chunk.topic_id ? ` (topic ${chunk.topic_id})` : ''} ${chunk.content}`
    const words = line.trim().split(/\s+/).filter(Boolean).length
    if (total > 0 && total + words > MAX_CONTEXT_WORDS) break
    lines.push(line)
    total += words
  }

  return lines.join('\n\n')
}

const batchSchema = z.object({
  questions: z.array(rawQuestionSchema).min(1).max(6),
})

function buildPrompt(
  batchSize: number,
  plan: (Level | null)[],
  topicList: string,
  context: string,
  focusQuestions: string[],
  multiTopic: boolean,
): string {
  const focus =
    focusQuestions.length > 0
      ? [
          '',
          'The learner answered these questions incorrectly. Write new questions that test the same underlying ideas:',
          ...focusQuestions.map((question) => `- ${question}`),
        ]
      : []

  const planLines = plan.slice(0, batchSize).map((level, index) =>
    level != null
      ? `- Question ${index + 1}: level ${level}.`
      : `- Question ${index + 1}: use the level assigned to its topic.`,
  )

  return [
    `Generate exactly ${batchSize} study questions from the context below.`,
    ...LEVEL_DEFINITIONS,
    multiTopic
      ? 'Each question must be written at the level assigned to its topic in the topic list below.'
      : 'Write each question at the exact level assigned below.',
    'Mix multiple-choice (type "mcq") and short-answer (type "short") questions.',
    'Rules:',
    '- Every question must be answerable from the context only.',
    '- MCQ questions need exactly 4 options and one correctIndex from 0 to 3.',
    '- Short questions must include a concise referenceAnswer.',
    '- Every question needs an explanation and the sourcePage where the answer appears.',
    '- topicId must be one of the topic ids listed below, or null.',
    '- Every question must include "level" set to 1, 2, or 3.',
    '- Foundation questions use simple recall and definitions. Core questions test understanding',
    '  and application. Challenge questions compare ideas, probe edge cases, or need multi-step reasoning.',
    '',
    'Question levels for this batch:',
    ...planLines,
    ...focus,
    'Return ONLY JSON in this shape:',
    '{"questions":[{"question":"...","type":"mcq","options":["a","b","c","d"],"correctIndex":0,',
    '"referenceAnswer":"...","explanation":"...","topicId":"<uuid or null>","sourcePage":3,"level":2}]}',
    '',
    'TOPICS:',
    topicList,
    '',
    'CONTEXT:',
    context,
  ].join('\n')
}

async function generateBatch(prompt: string, maxTokens: number): Promise<RawQuestion[]> {
  const data = await completeJson(
    [
      {
        role: 'system',
        content: 'You are an exam writer. You output strict JSON only, never prose or markdown fences.',
      },
      { role: 'user', content: prompt },
    ],
    batchSchema,
    { temperature: 0.2, maxTokens, timeoutMs: 25_000, preferFast: true },
  )
  return data.questions
}

function normalizeOptions(options: string[] | null | undefined): string[] | null {
  if (!Array.isArray(options) || options.length !== 4) return null
  const trimmed = options.map((option) => option.trim())
  if (trimmed.some((option) => option.length === 0)) return null
  const distinct = new Set(trimmed.map((option) => option.toLowerCase()))
  if (distinct.size !== 4) return null
  return trimmed
}

function toGeneratedQuestion(
  raw: RawQuestion,
  resolveTopicId: (question: RawQuestion) => string | null,
  plannedLevel: Level | null,
  resolveLevel: (question: RawQuestion, topicId: string | null, planned: Level | null) => Level,
): GeneratedQuestion | null {
  const referenceAnswer = raw.referenceAnswer.trim()
  if (!referenceAnswer) return null

  const topicId = resolveTopicId(raw)
  const level = resolveLevel(raw, topicId, plannedLevel)

  if (raw.type === 'mcq') {
    const options = normalizeOptions(raw.options)
    if (!options) return null
    const correctIndex = raw.correctIndex
    if (
      correctIndex == null ||
      !Number.isInteger(correctIndex) ||
      correctIndex < 0 ||
      correctIndex >= options.length ||
      !options[correctIndex]
    ) {
      return null
    }
    return {
      question: raw.question.trim(),
      type: 'mcq',
      options,
      correctIndex,
      referenceAnswer,
      explanation: raw.explanation.trim(),
      topicId,
      sourcePage: raw.sourcePage ?? null,
      level,
    }
  }

  return {
    question: raw.question.trim(),
    type: 'short',
    options: null,
    correctIndex: null,
    referenceAnswer,
    explanation: raw.explanation.trim(),
    topicId,
    sourcePage: raw.sourcePage ?? null,
    level,
  }
}

export interface GenerateQuestionsOptions {
  difficulty: 'easy' | 'medium' | 'hard'
  preferredTopicId?: string | null
  focusQuestions?: string[]
  overrideLevel?: Level | null
  topicLevels?: Map<string, Level>
  singleTopicId?: string | null
}

function questionLevelPlan(
  count: number,
  singleTopicId: string | null,
  overrideLevel: Level | null,
  topicLevels: Map<string, Level>,
): (Level | null)[] {
  if (overrideLevel != null) {
    return Array.from({ length: count }, () => overrideLevel)
  }
  if (!singleTopicId) {
    return Array.from({ length: count }, () => null)
  }
  const base = topicLevels.get(singleTopicId) ?? 2
  return Array.from({ length: count }, (_, index) => {
    if (index % 4 !== 3) return base
    const direction = Math.floor(index / 4) % 2 === 0 ? 1 : -1
    let next = base + direction
    if (next < 1 || next > 3) next = base - direction
    return clampLevel(next)
  })
}

export async function generateQuestions(
  chunks: QuizChunk[],
  topics: QuizTopic[],
  count: number,
  options: GenerateQuestionsOptions,
): Promise<GeneratedQuestion[]> {
  const {
    preferredTopicId = null,
    focusQuestions = [],
    overrideLevel = null,
    topicLevels = new Map<string, Level>(),
    singleTopicId = null,
  } = options

  const context = buildContext(chunks)
  if (!context.trim()) {
    throw new HttpError(422, 'There is no readable content to build a quiz from.')
  }

  const validTopicIds = new Set(topics.map((topic) => topic.id))
  const topicByPage = new Map<number, string>()
  const topicCounts = new Map<string, number>()
  for (const chunk of chunks) {
    if (!chunk.topic_id) continue
    topicCounts.set(chunk.topic_id, (topicCounts.get(chunk.topic_id) ?? 0) + 1)
    if (chunk.page_start != null && !topicByPage.has(chunk.page_start)) {
      topicByPage.set(chunk.page_start, chunk.topic_id)
    }
  }
  const dominantTopic =
    [...topicCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  const multiTopic = !singleTopicId && overrideLevel == null
  const topicList =
    topics
      .map((topic) => {
        const level = topicLevels.get(topic.id) ?? 2
        const suffix = multiTopic ? ` (level ${level})` : ''
        return `- ${topic.id}: ${topic.name}${suffix}`
      })
      .join('\n') || '(none)'

  const plan = questionLevelPlan(count, singleTopicId, overrideLevel, topicLevels)

  const resolveTopicId = (question: RawQuestion): string | null => {
    let topicId =
      question.topicId && validTopicIds.has(question.topicId) ? question.topicId : null
    if (!topicId && question.sourcePage != null) {
      const byPage = topicByPage.get(question.sourcePage)
      if (byPage && validTopicIds.has(byPage)) topicId = byPage
    }
    if (!topicId && preferredTopicId && validTopicIds.has(preferredTopicId)) {
      topicId = preferredTopicId
    }
    if (!topicId && dominantTopic && validTopicIds.has(dominantTopic)) {
      topicId = dominantTopic
    }
    return topicId
  }

  const resolveLevel = (
    question: RawQuestion,
    topicId: string | null,
    planned: Level | null,
  ): Level => {
    if (singleTopicId || overrideLevel != null) {
      return planned ?? overrideLevel ?? topicLevels.get(singleTopicId ?? '') ?? 2
    }
    if (topicId) {
      const byTopic = topicLevels.get(topicId)
      if (byTopic) return byTopic
    }
    return toLevel(question.level) ?? 2
  }

  const seen = new Set<string>()
  const collected: GeneratedQuestion[] = []

  const gather = (rawQuestions: RawQuestion[], levels: (Level | null)[]) => {
    rawQuestions.forEach((raw, index) => {
      if (collected.length >= count) return
      const key = raw.question.trim().toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      const planned = levels[index] ?? levels[levels.length - 1] ?? null
      const generated = toGeneratedQuestion(raw, resolveTopicId, planned, resolveLevel)
      if (generated) collected.push(generated)
    })
  }

  const strictSuffix =
    '\n\nIMPORTANT: Return ONLY valid JSON. No markdown fences, no prose, no extra text.'

  // Split the plan into batches of up to 3 questions and fire every batch in
  // parallel (one request per batch, all at once) instead of sequentially.
  const batchSize = 3
  const batches: { plan: (Level | null)[]; prompt: string }[] = []
  for (let i = 0; i < plan.length; i += batchSize) {
    const bp = plan.slice(i, i + batchSize)
    batches.push({
      plan: bp,
      prompt: buildPrompt(bp.length, bp, topicList, context, focusQuestions, multiTopic),
    })
  }

  const maxTokensFor = (n: number) => Math.max(400, n * 150 + 200)

  const gatherRound = async (items: typeof batches, strict: boolean) => {
    const results = await Promise.all(
      items.map(({ plan: bp, prompt }) =>
        generateBatch(strict ? prompt + strictSuffix : prompt, maxTokensFor(bp.length)),
      ),
    )
    results.forEach((rawQuestions, bi) => {
      gather(rawQuestions, items[bi].plan)
    })
  }

  await gatherRound(batches, false)

  if (collected.length < count) {
    // One fast retry round for the questions still missing.
    const needed = count - collected.length
    const retryBatches: { plan: (Level | null)[]; prompt: string }[] = []
    for (let i = 0; i < needed; i += batchSize) {
      const bp = plan.slice(collected.length + i, collected.length + i + batchSize)
      if (bp.length === 0) break
      retryBatches.push({
        plan: bp,
        prompt: buildPrompt(bp.length, bp, topicList, context, focusQuestions, multiTopic),
      })
    }
    if (retryBatches.length > 0) await gatherRound(retryBatches, true)
  }

  if (collected.length > 0) return collected.slice(0, count)
  throw new HttpError(
    502,
    'The model could not generate valid questions. Please try again.',
  )
}
