import type { Level, LevelTrend } from './levels'

export type RecommendationType =
  | 'review_now'
  | 'review_notes_simple'
  | 'clear_misconception'
  | 'quiz_foundation'
  | 'quiz_core'
  | 'quiz_challenge'
  | 'move_on'

export interface RecommendationInput {
  topicId: string
  topicName: string
  documentId: string
  level: Level
  trend: LevelTrend
  reason: string
  statAccuracy: number | null
  answered: number
  read: boolean
  openMisconceptions: { id: string; concept: string }[]
  dueCount: number
}

export interface Recommendation {
  type: RecommendationType
  topicId: string
  topic: string
  reason: string
  target: {
    panel: 'learn' | 'quiz' | 'gaps' | 'review'
    topicId: string
    level?: Level
    misconceptionId?: string
  }
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function buildRecommendations(
  inputs: RecommendationInput[],
  limit = 5,
): Recommendation[] {
  const recommendations: Recommendation[] = []
  const seen = new Set<string>()

  const push = (item: Recommendation) => {
    const key = `${item.type}:${item.topicId}`
    if (seen.has(key) || recommendations.length >= limit) return
    seen.add(key)
    recommendations.push(item)
  }

  for (const input of inputs) {
    if (input.dueCount > 0) {
      push({
        type: 'review_now',
        topicId: input.topicId,
        topic: input.topicName,
        reason: `You have ${input.dueCount} review${input.dueCount === 1 ? '' : 's'} due. Start a spaced-repetition review to keep them fresh.`,
        target: { panel: 'review', topicId: input.topicId },
      })
    }
    if (recommendations.length >= limit) return recommendations
  }

  for (const input of inputs) {
    for (const misconception of input.openMisconceptions) {
      push({
        type: 'clear_misconception',
        topicId: input.topicId,
        topic: input.topicName,
        reason: `You have an open misconception: ${misconception.concept}. Clear it with a short follow-up check.`,
        target: {
          panel: 'gaps',
          topicId: input.topicId,
          misconceptionId: misconception.id,
        },
      })
    }
    if (recommendations.length >= limit) return recommendations
  }

  for (const input of inputs) {
    const weak =
      input.answered >= 3 && input.statAccuracy !== null && input.statAccuracy < 0.5
    if ((input.level === 1 || weak) && !input.read) {
      push({
        type: 'review_notes_simple',
        topicId: input.topicId,
        topic: input.topicName,
        reason:
          input.level === 1
            ? 'This topic is at Foundation level. Start with the simpler explanation.'
            : `Your recent accuracy here is ${percent(input.statAccuracy ?? 0)}. A simpler explanation can rebuild the basics.`,
        target: { panel: 'learn', topicId: input.topicId },
      })
    }
    if (recommendations.length >= limit) return recommendations
  }

  for (const input of inputs) {
    const weak =
      input.answered >= 3 && input.statAccuracy !== null && input.statAccuracy < 0.5
    const strong =
      input.answered >= 3 && input.statAccuracy !== null && input.statAccuracy >= 0.75
    if (strong && input.read) continue

    if (input.level === 1 || weak) {
      push({
        type: 'quiz_foundation',
        topicId: input.topicId,
        topic: input.topicName,
        reason: weak
          ? `Your recent accuracy here is ${percent(input.statAccuracy ?? 0)}. Practice at Foundation level to rebuild the basics.`
          : 'This topic is at Foundation level. Practice with recall and definitions.',
        target: { panel: 'quiz', topicId: input.topicId, level: 1 },
      })
    } else if (input.level === 3 || strong) {
      push({
        type: 'quiz_challenge',
        topicId: input.topicId,
        topic: input.topicName,
        reason: strong
          ? `You're strong here (${percent(input.statAccuracy ?? 0)}). Try a Challenge quiz with edge cases.`
          : 'You are at Challenge level. Keep stretching with harder questions.',
        target: { panel: 'quiz', topicId: input.topicId, level: 3 },
      })
    } else {
      push({
        type: 'quiz_core',
        topicId: input.topicId,
        topic: input.topicName,
        reason:
          input.answered < 3
            ? 'Not assessed yet. Take a Core quiz to set your baseline.'
            : 'Practice at Core level to check your understanding.',
        target: { panel: 'quiz', topicId: input.topicId, level: 2 },
      })
    }
    if (recommendations.length >= limit) return recommendations
  }

  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]
    const strong =
      input.answered >= 3 && input.statAccuracy !== null && input.statAccuracy >= 0.75
    if (!strong || !input.read) continue
    const next = inputs[index + 1] ?? input
    push({
      type: 'move_on',
      topicId: input.topicId,
      topic: input.topicName,
      reason: `You're strong here (${percent(input.statAccuracy ?? 0)}) and you've read the notes. Move on to ${next.topicName === input.topicName ? 'the next section' : next.topicName}.`,
      target: { panel: 'learn', topicId: next.topicId },
    })
    if (recommendations.length >= limit) return recommendations
  }

  return recommendations
}
