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
  options: z.array(z.string().min(1)).optional().nullable(),
  correctIndex: z.number().int().min(0).max(3).optional().nullable(),
  referenceAnswer: z.string().min(1),
  explanation: z.string().min(1),
  topicId: z.string().optional().nullable(),
  sourcePage: z.number().int().min(1).optional().nullable(),
})

const quizSchema = z.object({
  questions: z.array(rawQuestionSchema).min(1),
})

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

function buildPrompt(batchSize: number, difficulty: string, topicList: string, context: string): string {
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

async function generateBatch(prompt: string): Promise<z.infer<typeof quizSchema>['questions']> {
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

export async function generateQuestions(
  chunks: QuizChunk[],
  topics: QuizTopic[],
  count: number,
  difficulty: 'easy' | 'medium' | 'hard',
  preferredTopicId: string | null = null,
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

  const batchSize = 3
  const prompt = buildPrompt(batchSize, difficulty, topicList, context)

  let allQuestions: z.infer<typeof quizSchema>['questions'] = []
  try {
    const [batch1, batch2] = await Promise.all([
      generateBatch(prompt),
      generateBatch(prompt),
    ])
    allQuestions = [...batch1, ...batch2]
  } catch {
    // One batch failed; retry both with a stricter reminder
    const strictPrompt = prompt + '\n\nIMPORTANT: Return ONLY valid JSON. No markdown fences, no prose, no extra text.'
    const [batch1, batch2] = await Promise.all([
      generateBatch(strictPrompt),
      generateBatch(strictPrompt),
    ])
    allQuestions = [...batch1, ...batch2]
  }

  // De-duplicate by question text (case-insensitive, trimmed)
  const seen = new Set<string>()
  const uniqueQuestions = allQuestions.filter((q) => {
    const key = q.question.trim().toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  // Cap at requested count
  const capped = uniqueQuestions.slice(0, count)

  // Validate against quizSchema
  const parsed = quizSchema.safeParse({ questions: capped })
  if (!parsed.success) {
    throw new HttpError(
      502,
      'The model could not generate valid questions. Please try again.',
    )
  }

  const valid: GeneratedQuestion[] = []
  for (const question of parsed.data.questions) {
    if (question.type === 'mcq') {
      if (!question.options || question.options.length !== 4) continue
      if (question.correctIndex == null) continue
    }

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

    valid.push({
      question: question.question.trim(),
      type: question.type,
      options: question.type === 'mcq' ? (question.options ?? null) : null,
      correctIndex: question.type === 'mcq' ? (question.correctIndex ?? null) : null,
      referenceAnswer: question.referenceAnswer.trim(),
      explanation: question.explanation.trim(),
      topicId,
      sourcePage: question.sourcePage ?? null,
    })

    if (valid.length >= count) break
  }

  if (valid.length > 0) return valid
  throw new HttpError(
    502,
    'The model could not generate valid questions. Please try again.',
  )
}
