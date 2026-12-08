import { z } from 'zod'
import { completeJson } from './llm'
import { HttpError } from './http'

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
}

const rawQuestionSchema = z.object({
  question: z.string().min(5),
  type: z.enum(['mcq', 'short']),
  options: z.array(z.string()).optional().nullable(),
  correctIndex: z.number().int().min(0).optional().nullable(),
  referenceAnswer: z.string().min(1),
  explanation: z.string().min(1),
  topicId: z.string().optional().nullable(),
  sourcePage: z.number().int().min(1).optional().nullable(),
})

type RawQuestion = z.infer<typeof rawQuestionSchema>

function buildContext(chunks: QuizChunk[]): string {
  const lines: string[] = []
  let total = 0

  for (const chunk of chunks) {
    const pageLabel =
      chunk.page_end && chunk.page_end !== chunk.page_start
        ? `p.${chunk.page_start}-${chunk.page_end}`
        : `p.${chunk.page_start}`
    const line = `[${pageLabel}]${chunk.topic_id ? ` (topic ${chunk.topic_id})` : ''} ${chunk.content}`
    if (lines.length >= 4 && total + line.length > 14_000) break
    lines.push(line)
    total += line.length
    if (lines.length >= 18) break
  }

  return lines.join('\n\n')
}

const batchSchema = z.object({
  questions: z.array(rawQuestionSchema).min(1).max(6),
})

function buildPrompt(
  batchSize: number,
  difficulty: string,
  topicList: string,
  context: string,
  focusQuestions: string[],
): string {
  const focus =
    focusQuestions.length > 0
      ? [
          '',
          'The learner answered these questions incorrectly. Write new questions that test the same underlying ideas:',
          ...focusQuestions.map((question) => `- ${question}`),
        ]
      : []

  return [
    `Generate exactly ${batchSize} study questions from the context below.`,
    `Difficulty: ${difficulty}.`,
    'Mix multiple-choice (type "mcq") and short-answer (type "short") questions.',
    'Rules:',
    '- Every question must be answerable from the context only.',
    '- MCQ questions need exactly 4 options and one correctIndex from 0 to 3.',
    '- Short questions must include a concise referenceAnswer.',
    '- Every question needs an explanation and the sourcePage where the answer appears.',
    '- topicId must be one of the topic ids listed below, or null.',
    ...focus,
    'Return ONLY JSON in this shape:',
    '{"questions":[{"question":"...","type":"mcq","options":["a","b","c","d"],"correctIndex":0,',
    '"referenceAnswer":"...","explanation":"...","topicId":"<uuid or null>","sourcePage":3}]}',
    '',
    'TOPICS:',
    topicList,
    '',
    'CONTEXT:',
    context,
  ].join('\n')
}

async function generateBatch(prompt: string): Promise<RawQuestion[]> {
  const data = await completeJson(
    [
      {
        role: 'system',
        content: 'You are an exam writer. You output strict JSON only, never prose or markdown fences.',
      },
      { role: 'user', content: prompt },
    ],
    batchSchema,
    { temperature: 0.2, maxTokens: 1400, timeoutMs: 90000 },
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
): GeneratedQuestion | null {
  const referenceAnswer = raw.referenceAnswer.trim()
  if (!referenceAnswer) return null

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
      topicId: resolveTopicId(raw),
      sourcePage: raw.sourcePage ?? null,
    }
  }

  return {
    question: raw.question.trim(),
    type: 'short',
    options: null,
    correctIndex: null,
    referenceAnswer,
    explanation: raw.explanation.trim(),
    topicId: resolveTopicId(raw),
    sourcePage: raw.sourcePage ?? null,
  }
}

export async function generateQuestions(
  chunks: QuizChunk[],
  topics: QuizTopic[],
  count: number,
  difficulty: 'easy' | 'medium' | 'hard',
  preferredTopicId: string | null = null,
  focusQuestions: string[] = [],
): Promise<GeneratedQuestion[]> {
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
  const topicList = topics.map((topic) => `- ${topic.id}: ${topic.name}`).join('\n') || '(none)'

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

  const seen = new Set<string>()
  const collected: GeneratedQuestion[] = []

  const gather = (rawQuestions: RawQuestion[]) => {
    for (const raw of rawQuestions) {
      if (collected.length >= count) break
      const key = raw.question.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const generated = toGeneratedQuestion(raw, resolveTopicId)
      if (generated) collected.push(generated)
    }
  }

  const strictSuffix =
    '\n\nIMPORTANT: Return ONLY valid JSON. No markdown fences, no prose, no extra text.'

  // Generate, validate and top up until the requested number of valid
  // questions is reached. Invalid MCQs (wrong option count, duplicate
  // options, or an out-of-range correct index) are dropped and retried.
  let attempts = 0
  while (collected.length < count && attempts < 3) {
    attempts += 1
    const batchSize = Math.max(1, Math.min(3, count - collected.length))
    const prompt = buildPrompt(batchSize, difficulty, topicList, context, focusQuestions)
    try {
      const [batch1, batch2] = await Promise.all([
        generateBatch(prompt),
        generateBatch(prompt),
      ])
      gather([...batch1, ...batch2])
    } catch {
      try {
        const [batch1, batch2] = await Promise.all([
          generateBatch(prompt + strictSuffix),
          generateBatch(prompt + strictSuffix),
        ])
        gather([...batch1, ...batch2])
      } catch {
        // Try another round until the attempt budget is exhausted.
      }
    }
  }

  if (collected.length > 0) return collected.slice(0, count)
  throw new HttpError(
    502,
    'The model could not generate valid questions. Please try again.',
  )
}
