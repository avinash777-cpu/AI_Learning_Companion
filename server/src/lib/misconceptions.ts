import { z } from 'zod'

export const categories = ['conceptual', 'careless', 'guess', 'unclear'] as const
export const confidences = ['low', 'medium', 'high'] as const

export type MisconceptionCategory = (typeof categories)[number]
export type MisconceptionConfidence = (typeof confidences)[number]

export const diagnosisSchema = z.object({
  concept: z.string().min(2).max(90),
  category: z.enum(categories),
  confidence: z.enum(confidences),
  diagnosis: z.string().min(10).max(700),
  explanation: z.string().min(10).max(1000),
  sourcePage: z.number().int().min(1).max(5000).nullable().optional(),
  simplerExplanation: z.string().min(5).max(700),
  followup: z.object({
    question: z.string().min(5).max(500),
    options: z.array(z.string().min(1).max(300)).length(4),
    correctIndex: z.number().int().min(0).max(3),
  }),
})

export type RawDiagnosis = z.infer<typeof diagnosisSchema>

export const followupGenerationSchema = z.object({
  question: z.string().min(5).max(500),
  options: z.array(z.string().min(1).max(300)).length(4),
  correctIndex: z.number().int().min(0).max(3),
  simplerExplanation: z.string().min(5).max(700),
})

export type RawFollowup = z.infer<typeof followupGenerationSchema>

export interface DiagnosisContext {
  topicName: string | null
  question: string
  type: 'mcq' | 'short'
  options: string[] | null
  correctAnswer: string
  studentAnswer: string
  sourcePage: number | null
  existingExplanation: string | null
}

export function buildDiagnosisPrompt(context: DiagnosisContext): string {
  const options =
    context.options && context.options.length > 0
      ? context.options.map((option, index) => `${index + 1}. ${option}`).join('\n')
      : 'n/a'

  return [
    'A learner answered a study question incorrectly. Diagnose the specific misconception behind the answer.',
    'Return ONLY valid JSON in this shape:',
    '{"concept":"...","category":"conceptual|careless|guess|unclear","confidence":"low|medium|high",',
    '"diagnosis":"...","explanation":"...","sourcePage":2,"simplerExplanation":"...",',
    '"followup":{"question":"...","options":["...","...","...","..."],"correctIndex":0}}',
    '',
    'Rules:',
    '- concept: the specific idea that was misunderstood, 2-6 words. Do not use the topic name alone.',
    '- category: conceptual = a wrong mental model; careless = knew it but slipped; guess = likely guessed;',
    '  unclear = not enough evidence.',
    '- confidence: high only if the answer clearly shows a repeatable misunderstanding,',
    '  medium if likely, low if it could easily be a slip or a guess.',
    '- diagnosis: 1-2 non-judgmental sentences that reference what the learner chose and the likely reasoning error.',
    '- explanation: 2-4 sentences that correct the idea using only the provided question context.',
    '- sourcePage: the page or slide the question came from, or null.',
    '- simplerExplanation: 1-2 plain-language sentences that re-explain the idea as simply as possible.',
    '- followup: ONE easier multiple-choice check with exactly 4 distinct plausible options and one correctIndex.',
    '  It must test the same idea, not repeat the original question, and be answerable from the context.',
    '',
    `TOPIC: ${context.topicName ?? 'General'}`,
    `SOURCE PAGE: ${context.sourcePage ?? 'unknown'}`,
    `QUESTION TYPE: ${context.type}`,
    `QUESTION: ${context.question}`,
    `OPTIONS:\n${options}`,
    `CORRECT ANSWER: ${context.correctAnswer || '(not provided)'}`,
    `LEARNER ANSWER: ${context.studentAnswer || '(no answer)'}`,
    `EXISTING EXPLANATION: ${context.existingExplanation || '(none)'}`,
  ].join('\n')
}

export interface FollowupContext {
  concept: string
  category: MisconceptionCategory
  diagnosis: string
  explanation: string
  simplerExplanation: string | null
  sourcePage: number | null
}

export function buildFollowupPrompt(context: FollowupContext): string {
  return [
    'The learner still missed a follow-up check for a misconception. Write an even simpler multiple-choice check.',
    'Return ONLY valid JSON in this shape:',
    '{"question":"...","options":["...","...","...","..."],"correctIndex":0,"simplerExplanation":"..."}',
    '',
    'Rules:',
    '- The question must test the same underlying idea with fresh wording, not repeat the previous check.',
    '- Provide exactly 4 distinct plausible options and one correctIndex from 0 to 3.',
    '- simplerExplanation: 1-2 short, plain sentences that explain the idea without jargon;',
    '  it will be shown if the learner misses this easier check.',
    '',
    `CONCEPT: ${context.concept}`,
    `CATEGORY: ${context.category}`,
    `DIAGNOSIS: ${context.diagnosis}`,
    `TARGETED EXPLANATION: ${context.explanation}`,
    `SIMPLER EXPLANATION: ${context.simplerExplanation ?? '(none)'}`,
    `SOURCE PAGE: ${context.sourcePage ?? 'unknown'}`,
  ].join('\n')
}

export interface DiagnosisCandidate {
  questionId: string
  topicId: string | null
  sourcePage: number | null
  raw: RawDiagnosis
}

export interface GroupedDiagnosis {
  questionId: string
  topicId: string | null
  sourcePage: number | null
  concept: string
  category: MisconceptionCategory
  confidence: MisconceptionConfidence
  diagnosis: string
  explanation: string
  simplerExplanation: string
  followup: RawDiagnosis['followup']
  occurrences: number
}

const confidenceRank: Record<MisconceptionConfidence, number> = {
  low: 0,
  medium: 1,
  high: 2,
}

/**
 * Groups diagnoses that describe the same idea and applies the confidence cap:
 * a single wrong answer can never be "high"; high requires the same idea on
 * two or more questions.
 */
export function groupAndCapDiagnoses(candidates: DiagnosisCandidate[]): GroupedDiagnosis[] {
  const groups = new Map<
    string,
    { item: GroupedDiagnosis; rank: number }
  >()

  for (const candidate of candidates) {
    const key = candidate.raw.concept.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!key) continue
    const sourcePage = candidate.raw.sourcePage ?? candidate.sourcePage
    const existing = groups.get(key)

    if (!existing) {
      groups.set(key, {
        item: {
          questionId: candidate.questionId,
          topicId: candidate.topicId,
          sourcePage,
          concept: candidate.raw.concept.trim(),
          category: candidate.raw.category,
          confidence: candidate.raw.confidence,
          diagnosis: candidate.raw.diagnosis.trim(),
          explanation: candidate.raw.explanation.trim(),
          simplerExplanation: candidate.raw.simplerExplanation.trim(),
          followup: candidate.raw.followup,
          occurrences: 1,
        },
        rank: confidenceRank[candidate.raw.confidence],
      })
      continue
    }

    existing.item.occurrences += 1
    const nextRank = confidenceRank[candidate.raw.confidence]
    if (nextRank > existing.rank) {
      existing.item = {
        questionId: candidate.questionId,
        topicId: candidate.topicId,
        sourcePage,
        concept: candidate.raw.concept.trim(),
        category: candidate.raw.category,
        confidence: candidate.raw.confidence,
        diagnosis: candidate.raw.diagnosis.trim(),
        explanation: candidate.raw.explanation.trim(),
        simplerExplanation: candidate.raw.simplerExplanation.trim(),
        followup: candidate.raw.followup,
        occurrences: existing.item.occurrences,
      }
      existing.rank = nextRank
    }
  }

  const grouped = [...groups.values()].map((entry) => entry.item)
  for (const item of grouped) {
    if (item.occurrences < 2 && item.confidence === 'high') {
      item.confidence = 'medium'
    }
  }
  return grouped
}
