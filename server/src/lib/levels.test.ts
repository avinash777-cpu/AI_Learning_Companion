import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLevel, windowedStats } from './levels'
import { generateSchema } from '../routes/quizzes'
import type { HistoryAnswer, Level, LevelState } from './levels'

const NOW = Date.parse('2026-12-09T12:00:00Z')
let counter = 0

function makeAnswer(
  options: { correct?: boolean; level?: Level | null; blank?: boolean; minutesAgo?: number } = {},
): HistoryAnswer {
  const correct = options.correct ?? true
  counter += 1
  return {
    questionId: `q-${counter}`,
    difficulty: options.level === undefined ? 2 : options.level,
    score: options.blank ? 0 : correct ? 1 : 0,
    correct: options.blank ? false : correct,
    blank: options.blank ?? false,
    createdAt: new Date(NOW - (options.minutesAgo ?? counter) * 60_000).toISOString(),
  }
}

function history(
  count: number,
  options: { correct?: boolean; level?: Level | null; blank?: boolean } = {},
): HistoryAnswer[] {
  return Array.from({ length: count }, () => makeAnswer(options))
}

function state(level: Level, answersSinceChange = 0): LevelState {
  return { level, answersSinceChange, lastChange: 'none' }
}

test('a single correct answer never raises the level', () => {
  const decision = evaluateLevel({
    state: state(2, 5),
    history: history(1),
    newAnswerCount: 0,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.level, 2)
  assert.equal(decision.change, 'none')
})

test('a single wrong answer never lowers the level', () => {
  const decision = evaluateLevel({
    state: state(2, 5),
    history: history(1, { correct: false }),
    newAnswerCount: 0,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.level, 2)
  assert.equal(decision.change, 'none')
})

test('5 of 5 correct at Core raises to Challenge', () => {
  const decision = evaluateLevel({
    state: state(2),
    history: history(5),
    newAnswerCount: 5,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'up')
  assert.equal(decision.level, 3)
  assert.equal(decision.answersSinceChange, 0)
})

test('1 of 5 correct at Core lowers to Foundation', () => {
  const answers = [...history(1), ...history(4, { correct: false })]
  const decision = evaluateLevel({
    state: state(2),
    history: answers,
    newAnswerCount: 5,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'down')
  assert.equal(decision.level, 1)
  assert.equal(decision.answersSinceChange, 0)
})

test('cooldown blocks a change after a recent level change', () => {
  const decision = evaluateLevel({
    state: state(2, 0),
    history: history(6),
    newAnswerCount: 1,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'none')
  assert.equal(decision.level, 2)
  assert.equal(decision.answersSinceChange, 1)
})

test('an open misconception blocks moving up', () => {
  const decision = evaluateLevel({
    state: state(2),
    history: history(5),
    newAnswerCount: 5,
    hasOpenMisconception: true,
    now: NOW,
  })
  assert.equal(decision.change, 'none')
  assert.equal(decision.level, 2)
})

test('never drops below Foundation', () => {
  const decision = evaluateLevel({
    state: state(1),
    history: history(5, { correct: false, level: 1 }),
    newAnswerCount: 5,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'none')
  assert.equal(decision.level, 1)
})

test('never rises above Challenge', () => {
  const decision = evaluateLevel({
    state: state(3),
    history: history(5, { level: 3 }),
    newAnswerCount: 5,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'none')
  assert.equal(decision.level, 3)
})

test('blank answers do not count against the learner', () => {
  const answers = [...history(4, { blank: true }), ...history(5)]
  const decision = evaluateLevel({
    state: state(2),
    history: answers,
    newAnswerCount: 5,
    hasOpenMisconception: false,
    now: NOW,
  })
  assert.equal(decision.change, 'up')
  assert.equal(decision.level, 3)
})

test('answers at another level count at half weight', () => {
  const stats = windowedStats(
    [makeAnswer({ correct: true, level: 2 }), makeAnswer({ correct: false, level: 1 })],
    2,
    NOW,
  )
  assert.ok(Math.abs(stats.weightedAccuracy - 2 / 3) < 0.001)
  assert.equal(stats.countAtLevel, 1)
})

test('quiz generate schema accepts null level as auto', () => {
  const parsed = generateSchema.parse({ documentId: '00000000-0000-0000-0000-000000000000', level: null })
  assert.equal(parsed.level, null)
})

test('quiz generate schema accepts omitted level as auto', () => {
  const parsed = generateSchema.parse({ documentId: '00000000-0000-0000-0000-000000000000' })
  assert.equal(parsed.level, undefined)
})

test('quiz generate schema accepts an explicit numeric level', () => {
  const parsed = generateSchema.parse({ documentId: '00000000-0000-0000-0000-000000000000', level: 3 })
  assert.equal(parsed.level, 3)
})
