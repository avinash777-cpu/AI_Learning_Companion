export type ReviewRating = 'forgot' | 'hard' | 'good' | 'easy'

export interface ScheduleInput {
  ease: number
  intervalDays: number
  repetitions: number
  lapses: number
  rating: ReviewRating
  now: () => number
}

export interface ScheduleOutput {
  ease: number
  intervalDays: number
  repetitions: number
  lapses: number
  dueAt: string
  lastRating: ReviewRating
}

const MIN_EASE = 1.3
const MAX_EASE = 3.0
const MAX_INTERVAL_DAYS = 180

export function scheduleReview(input: ScheduleInput): ScheduleOutput {
  const { ease, intervalDays, repetitions, lapses, rating, now } = input

  let nextEase = ease
  let nextInterval = intervalDays
  let nextReps = repetitions
  let nextLapses = lapses

  if (rating === 'forgot') {
    nextLapses = lapses + 1
    nextReps = 0
    nextInterval = 1
    nextEase = Math.max(MIN_EASE, ease - 0.2)
  } else if (rating === 'hard') {
    nextInterval = Math.max(1, intervalDays * 1.2)
    nextEase = Math.max(MIN_EASE, ease - 0.15)
    nextReps = repetitions + 1
  } else if (rating === 'good') {
    if (repetitions === 0) {
      nextInterval = 1
    } else if (repetitions === 1) {
      nextInterval = 3
    } else {
      nextInterval = intervalDays * ease
    }
    nextReps = repetitions + 1
  } else if (rating === 'easy') {
    if (repetitions === 0) {
      nextInterval = 3
    } else {
      nextInterval = intervalDays * ease * 1.3
    }
    nextReps = repetitions + 1
    nextEase = Math.min(MAX_EASE, ease + 0.15)
  }

  nextInterval = Math.min(MAX_INTERVAL_DAYS, Math.max(1, nextInterval))

  const dueAt = new Date(now() + nextInterval * 24 * 60 * 60 * 1000).toISOString()

  return {
    ease: Number(nextEase.toFixed(2)),
    intervalDays: Number(nextInterval.toFixed(2)),
    repetitions: nextReps,
    lapses: nextLapses,
    dueAt,
    lastRating: rating,
  }
}

export interface RetentionResult {
  retention: number | null
  count: number
}

export function retentionForRatings(ratings: ReviewRating[]): RetentionResult {
  const last10 = ratings.slice(-10)
  if (last10.length < 5) return { retention: null, count: last10.length }
  const goodOrEasy = last10.filter((r) => r === 'good' || r === 'easy').length
  return { retention: Number(((goodOrEasy / last10.length) * 100).toFixed(0)) / 100, count: last10.length }
}
