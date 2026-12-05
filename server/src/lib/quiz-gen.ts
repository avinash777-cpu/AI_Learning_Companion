import { z } from 'zod'
import { complete, extractJson } from './llm'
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

  const basePrompt = [
    `Generate exactly ${count} study questions from the context below.`,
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

  let lastError: unknown = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt =
      attempt === 0
        ? basePrompt
        : `${basePrompt}\n\nIMPORTANT: Your previous response was not valid JSON. Return ONLY the JSON object.`

    try {
      const content = await complete(
        [
          {
            role: 'system',
            content:
              'You are an exam writer. You output strict JSON only, never prose or markdown fences.',
          },
          { role: 'user', content: prompt },
        ],
        { temperature: attempt === 0 ? 0.4 : 0.1, maxTokens: 2600 },
      )

      const parsed = quizSchema.safeParse(extractJson(content))
      if (!parsed.success) {
        lastError = parsed.error
        continue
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
      lastError = new Error('No valid questions in model response')
    } catch (error) {
      lastError = error
    }
  }

  const detail = lastError instanceof Error ? ` ${lastError.message}` : ''
  throw new HttpError(502, `The model could not generate valid questions. Please try again.${detail}`)
}
