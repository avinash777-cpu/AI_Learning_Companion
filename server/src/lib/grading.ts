import { z } from 'zod'
import { complete, extractJson } from './llm'
import { supabaseAdmin } from './supabase'

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'its', 'may', 'new', 'now',
  'old', 'see', 'two', 'way', 'who', 'boy', 'did', 'she', 'use', 'her', 'what', 'when', 'where',
  'which', 'while', 'with', 'would', 'there', 'their', 'they', 'this', 'that', 'from', 'have',
  'will', 'your', 'about', 'into', 'than', 'then', 'them', 'these', 'such', 'some', 'only',
  'also', 'more', 'most', 'very', 'much', 'many', 'each', 'other', 'because', 'been', 'were',
  'being', 'does', 'doing', 'should', 'could', 'might', 'must', 'shall', 'onto', 'upon',
])

function significantWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (word) => word.length > 3 && !STOPWORDS.has(word),
  )
}

export function keywordOverlapScore(reference: string, answer: string): number {
  const referenceWords = new Set(significantWords(reference))
  if (referenceWords.size === 0) return 0
  const answerWords = new Set(significantWords(answer))
  let matches = 0
  referenceWords.forEach((word) => {
    if (answerWords.has(word)) matches += 1
  })
  return Math.min(1, matches / referenceWords.size)
}

const gradeSchema = z.object({
  score: z.number().min(0).max(1),
  feedback: z.string().min(1).max(800),
})

export async function gradeShortAnswer(
  question: string,
  referenceAnswer: string,
  answer: string,
): Promise<{ score: number; feedback: string }> {
  if (!answer.trim()) return { score: 0, feedback: 'No answer given.' }

  // Deterministic checks first so submitting the stored reference answer
  // always scores full marks and an unrelated answer always scores zero.
  const normalizedAnswer = answer.trim().toLowerCase().replace(/\s+/g, ' ')
  const normalizedReference = referenceAnswer.trim().toLowerCase().replace(/\s+/g, ' ')
  if (normalizedAnswer && normalizedAnswer === normalizedReference) {
    return { score: 1, feedback: 'Correct — matches the expected answer.' }
  }
  const overlap = keywordOverlapScore(referenceAnswer, answer)
  if (overlap === 1) {
    return { score: 1, feedback: 'Correct — covers all the key ideas.' }
  }
  if (overlap === 0) {
    return {
      score: 0,
      feedback: `Not quite. The expected answer is: ${referenceAnswer}`,
    }
  }

  const prompt = [
    'Grade the student answer against the reference answer.',
    'Rubric: 1 = fully correct and complete; 0.75 = mostly correct; 0.5 = partially correct;',
    '0.25 = minimal understanding; 0 = incorrect. Accept fair paraphrases.',
    'Return ONLY JSON: {"score":0.0,"feedback":"one or two sentences"}',
    '',
    `QUESTION: ${question}`,
    `REFERENCE ANSWER: ${referenceAnswer}`,
    `STUDENT ANSWER: ${answer}`,
  ].join('\n')

  try {
    const content = await complete(
      [
        { role: 'system', content: 'You are a strict but fair grader. Output strict JSON only.' },
        { role: 'user', content: prompt },
      ],
      { temperature: 0, maxTokens: 300 },
    )
    const parsed = gradeSchema.safeParse(extractJson(content))
    if (parsed.success) return parsed.data
  } catch {
    // Fall back to deterministic keyword overlap below.
  }

  const score = keywordOverlapScore(referenceAnswer, answer)
  const feedback =
    score >= 0.75
      ? 'Good answer — it covers the key ideas.'
      : score > 0
        ? `Partially correct. Key ideas to include: ${referenceAnswer}`
        : `The reference answer is: ${referenceAnswer}`
  return { score, feedback }
}

interface AttemptAnswerRow {
  score: number
  attempt_id: string | null
  question_id: string
  attempts: { created_at: string } | { created_at: string }[] | null
}

function attemptCreatedAt(row: AttemptAnswerRow): string | null {
  const relation = row.attempts
  if (!relation) return null
  if (Array.isArray(relation)) return relation[0]?.created_at ?? null
  return relation.created_at ?? null
}

/**
 * Recomputes a topic's accuracy with exponential recency weighting
 * (14-day half-life) so newer attempts count more than old ones.
 */
export async function recomputeTopicStats(userId: string, topicId: string): Promise<void> {
  const { data: questions, error: questionError } = await supabaseAdmin
    .from('questions')
    .select('id')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
  if (questionError) throw new Error(questionError.message)

  const questionIds = (questions ?? []).map((question) => question.id as string)
  if (questionIds.length === 0) {
    await supabaseAdmin
      .from('topic_stats')
      .delete()
      .eq('user_id', userId)
      .eq('topic_id', topicId)
    return
  }

  const { data: rows, error: answerError } = await supabaseAdmin
    .from('attempt_answers')
    .select('score, attempt_id, question_id, attempts(created_at)')
    .eq('user_id', userId)
    .in('question_id', questionIds)
  if (answerError) throw new Error(answerError.message)

  const answers = (rows ?? []) as unknown as AttemptAnswerRow[]
  if (answers.length === 0) {
    await supabaseAdmin
      .from('topic_stats')
      .delete()
      .eq('user_id', userId)
      .eq('topic_id', topicId)
    return
  }

  const now = Date.now()
  const attemptIds = new Set<string>()
  let weightedScore = 0
  let weightTotal = 0
  let correctTotal = 0

  for (const row of answers) {
    const createdAt = attemptCreatedAt(row)
    const ageDays = createdAt ? (now - new Date(createdAt).getTime()) / 86_400_000 : 0
    const weight = Math.exp(-Math.max(0, ageDays) / 14)
    const score = Number(row.score) || 0
    weightedScore += score * weight
    weightTotal += weight
    correctTotal += score
    if (row.attempt_id) attemptIds.add(row.attempt_id)
  }

  const accuracy = weightTotal > 0 ? weightedScore / weightTotal : 0

  const { error: upsertError } = await supabaseAdmin.from('topic_stats').upsert(
    {
      user_id: userId,
      topic_id: topicId,
      accuracy,
      attempts: attemptIds.size,
      questions_answered: answers.length,
      correct_count: correctTotal,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,topic_id' },
  )
  if (upsertError) throw new Error(upsertError.message)
}
