export type Level = 1 | 2 | 3
export type LevelChange = 'up' | 'down' | 'none'
export type LevelTrend = LevelChange | 'steady'

export const LEVEL_LABELS: Record<Level, string> = {
  1: 'Foundation',
  2: 'Core',
  3: 'Challenge',
}

export const WINDOW_SIZE = 8
export const HALF_LIFE_DAYS = 14
export const UP_MIN_ANSWERS = 5
export const DOWN_MIN_ANSWERS = 4
export const UP_THRESHOLD = 0.8
export const DOWN_THRESHOLD = 0.45
export const COOLDOWN_ANSWERS = 4

export interface LevelState {
  level: Level
  answersSinceChange: number
  lastChange: LevelChange
}

export interface HistoryAnswer {
  questionId: string
  difficulty: Level | null
  score: number
  correct: boolean
  blank: boolean
  createdAt: string
}

export interface WindowStats {
  windowSize: number
  countAtLevel: number
  correctAtLevel: number
  weightedAccuracy: number
}

export interface RecommendationInputs {
  level: Level
  accuracy: number
  currentLevelAnswerCount: number
  answersNeeded: number
  blockedByMisconception: boolean
  cooldownRemaining: number
}

export interface LevelDecision {
  level: Level
  previousLevel: Level
  change: LevelChange
  reason: string
  answersSinceChange: number
  recommendation: RecommendationInputs
}

export interface LevelSummary {
  level: Level
  label: string
  accuracy: number
  currentLevelAnswerCount: number
  correctAtLevel: number
  windowSize: number
  answersNeeded: number
  cooldownRemaining: number
  blockedByMisconception: boolean
  reason: string
}

export function toLevel(value: unknown): Level | null {
  const numeric = Number(value)
  if (numeric === 1 || numeric === 2 || numeric === 3) return numeric
  return null
}

export function clampLevel(value: number): Level {
  if (value <= 1) return 1
  if (value >= 3) return 3
  return 2
}

export function levelLabel(level: Level): string {
  return LEVEL_LABELS[level]
}

export function windowedStats(
  history: HistoryAnswer[],
  currentLevel: Level,
  now: number = Date.now(),
): WindowStats {
  const answered = history
    .filter((answer) => !answer.blank && Number.isFinite(Date.parse(answer.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, WINDOW_SIZE)

  let weightedScore = 0
  let weightTotal = 0
  let countAtLevel = 0
  let correctAtLevel = 0

  for (const answer of answered) {
    const ageDays = Math.max(0, (now - Date.parse(answer.createdAt)) / 86_400_000)
    const recency = Math.exp(-ageDays / HALF_LIFE_DAYS)
    const answerLevel = answer.difficulty ?? currentLevel
    const levelFactor = answerLevel === currentLevel ? 1 : 0.5
    const weight = recency * levelFactor
    const score = Math.min(1, Math.max(0, Number(answer.score) || 0))
    weightedScore += score * weight
    weightTotal += weight
    if (answerLevel === currentLevel) {
      countAtLevel += 1
      if (answer.correct || score >= 0.75) correctAtLevel += 1
    }
  }

  return {
    windowSize: answered.length,
    countAtLevel,
    correctAtLevel,
    weightedAccuracy: weightTotal > 0 ? weightedScore / weightTotal : 0,
  }
}

function pluralAnswers(count: number): string {
  return `${count} more answer${count === 1 ? '' : 's'}`
}

function recentSummary(stats: WindowStats, level: Level): string {
  const label = LEVEL_LABELS[level]
  if (stats.countAtLevel === 0) {
    return `No recent answers at ${label} level yet.`
  }
  return `${stats.correctAtLevel} of your last ${stats.countAtLevel} answers were correct at ${label} level.`
}

function buildRecommendationInputs(
  level: Level,
  stats: WindowStats,
  answersSinceChange: number,
  blockedByMisconception: boolean,
): RecommendationInputs {
  const cooldownRemaining = Math.max(0, COOLDOWN_ANSWERS - answersSinceChange)
  const downGap = Math.max(0, DOWN_MIN_ANSWERS - stats.countAtLevel)
  let answersNeeded = Math.max(cooldownRemaining, downGap)

  if (stats.weightedAccuracy >= UP_THRESHOLD) {
    answersNeeded = Math.max(answersNeeded, Math.max(0, UP_MIN_ANSWERS - stats.countAtLevel))
  } else if (stats.countAtLevel >= DOWN_MIN_ANSWERS) {
    answersNeeded = Math.max(answersNeeded, 1)
  }

  return {
    level,
    accuracy: stats.weightedAccuracy,
    currentLevelAnswerCount: stats.countAtLevel,
    answersNeeded,
    blockedByMisconception,
    cooldownRemaining,
  }
}

export function evaluateLevel(input: {
  state: LevelState
  history: HistoryAnswer[]
  newAnswerCount: number
  hasOpenMisconception: boolean
  now?: number
}): LevelDecision {
  const now = input.now ?? Date.now()
  const previousLevel = input.state.level
  const answersSinceChange = input.state.answersSinceChange + Math.max(0, input.newAnswerCount)
  const stats = windowedStats(input.history, previousLevel, now)
  const cooldownSatisfied = answersSinceChange >= COOLDOWN_ANSWERS
  const canMoveUp =
    previousLevel < 3 &&
    cooldownSatisfied &&
    !input.hasOpenMisconception &&
    stats.countAtLevel >= UP_MIN_ANSWERS &&
    stats.weightedAccuracy >= UP_THRESHOLD
  const canMoveDown =
    previousLevel > 1 &&
    cooldownSatisfied &&
    stats.countAtLevel >= DOWN_MIN_ANSWERS &&
    stats.weightedAccuracy < DOWN_THRESHOLD

  let change: LevelChange = 'none'
  let level: Level = previousLevel
  if (canMoveUp) {
    change = 'up'
    level = clampLevel(previousLevel + 1)
  } else if (canMoveDown) {
    change = 'down'
    level = clampLevel(previousLevel - 1)
  }

  const nextAnswersSinceChange = change === 'none' ? answersSinceChange : 0
  const afterStats = change === 'none' ? stats : windowedStats(input.history, level, now)
  const recommendation = buildRecommendationInputs(
    level,
    afterStats,
    nextAnswersSinceChange,
    input.hasOpenMisconception,
  )

  const summary = recentSummary(stats, previousLevel)
  let reason: string
  if (change === 'up') {
    reason = `${summary} You're moving up to ${LEVEL_LABELS[level]}.`
  } else if (change === 'down') {
    reason = `${summary} You're moving down to ${LEVEL_LABELS[level]}.`
  } else if (
    input.hasOpenMisconception &&
    stats.countAtLevel >= UP_MIN_ANSWERS &&
    stats.weightedAccuracy >= UP_THRESHOLD &&
    previousLevel < 3
  ) {
    reason = `${summary} Your level stays at ${LEVEL_LABELS[previousLevel]} until you clear your open misconception.`
  } else {
    reason = `${summary} Staying at ${LEVEL_LABELS[level]} — ${pluralAnswers(
      recommendation.answersNeeded,
    )} before your level can change.`
  }

  return {
    level,
    previousLevel,
    change,
    reason,
    answersSinceChange: nextAnswersSinceChange,
    recommendation,
  }
}

export function summarizeLevel(input: {
  state: LevelState
  history: HistoryAnswer[]
  hasOpenMisconception: boolean
  now?: number
}): LevelSummary {
  const now = input.now ?? Date.now()
  const stats = windowedStats(input.history, input.state.level, now)
  const recommendation = buildRecommendationInputs(
    input.state.level,
    stats,
    input.state.answersSinceChange,
    input.hasOpenMisconception,
  )
  const summary = recentSummary(stats, input.state.level)
  let reason =
    recommendation.answersNeeded > 0
      ? `${summary} ${pluralAnswers(recommendation.answersNeeded)} before your level can change.`
      : summary
  if (
    input.hasOpenMisconception &&
    stats.countAtLevel >= UP_MIN_ANSWERS &&
    stats.weightedAccuracy >= UP_THRESHOLD &&
    input.state.level < 3
  ) {
    reason = `${summary} Your level stays at ${LEVEL_LABELS[input.state.level]} until you clear your open misconception.`
  }

  return {
    level: input.state.level,
    label: LEVEL_LABELS[input.state.level],
    accuracy: stats.weightedAccuracy,
    currentLevelAnswerCount: stats.countAtLevel,
    correctAtLevel: stats.correctAtLevel,
    windowSize: stats.windowSize,
    answersNeeded: recommendation.answersNeeded,
    cooldownRemaining: recommendation.cooldownRemaining,
    blockedByMisconception: input.hasOpenMisconception,
    reason,
  }
}
