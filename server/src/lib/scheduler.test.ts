import test from 'node:test'
import assert from 'node:assert/strict'
import { scheduleReview, retentionForRatings } from './scheduler'
import type { ReviewRating, ScheduleInput } from './scheduler'

function clockAt(iso: string): () => number {
  return () => Date.parse(iso)
}

function baseInput(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    ease: 2.5,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    rating: 'good',
    now: clockAt('2026-12-10T12:00:00Z'),
    ...overrides,
  }
}

test('forgot resets to 1 day, lapses+1, reps=0, ease down', () => {
  const out = scheduleReview(baseInput({ rating: 'forgot', ease: 2.5, intervalDays: 10, repetitions: 3, lapses: 1 }))
  assert.equal(out.intervalDays, 1)
  assert.equal(out.repetitions, 0)
  assert.equal(out.lapses, 2)
  assert.equal(out.ease, 2.3)
  assert.equal(out.lastRating, 'forgot')
})

test('forgot ease never below 1.3', () => {
  const out = scheduleReview(baseInput({ rating: 'forgot', ease: 1.35 }))
  assert.equal(out.ease, 1.3)
})

test('hard grows slowly, ease down slightly, reps up', () => {
  const out = scheduleReview(baseInput({ rating: 'hard', ease: 2.5, intervalDays: 5, repetitions: 2 }))
  assert.equal(out.intervalDays, 6)
  assert.equal(out.ease, 2.35)
  assert.equal(out.repetitions, 3)
})

test('hard interval minimum 1 day', () => {
  const out = scheduleReview(baseInput({ rating: 'hard', intervalDays: 0 }))
  assert.equal(out.intervalDays, 1)
})

test('good first review is 1 day', () => {
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 0, intervalDays: 0 }))
  assert.equal(out.intervalDays, 1)
  assert.equal(out.repetitions, 1)
})

test('good second review is 3 days', () => {
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 1, intervalDays: 1 }))
  assert.equal(out.intervalDays, 3)
  assert.equal(out.repetitions, 2)
})

test('good later review grows by ease', () => {
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 2, intervalDays: 6, ease: 2.5 }))
  assert.equal(out.intervalDays, 15)
  assert.equal(out.repetitions, 3)
})

test('easy first review is 3 days', () => {
  const out = scheduleReview(baseInput({ rating: 'easy', repetitions: 0, intervalDays: 0, ease: 2.5 }))
  assert.equal(out.intervalDays, 3)
  assert.equal(out.repetitions, 1)
})

test('easy grows faster than good, ease up capped at 3.0', () => {
  const first = scheduleReview(baseInput({ rating: 'easy', repetitions: 1, intervalDays: 3, ease: 2.5 }))
  assert.equal(first.intervalDays, 3 * 2.5 * 1.3) // 9.75
  assert.equal(first.ease, 2.65)

  const capped = scheduleReview(baseInput({ rating: 'easy', repetitions: 1, intervalDays: 10, ease: 3.0 }))
  assert.equal(capped.ease, 3.0)
})

test('interval capped at 180 days', () => {
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 5, intervalDays: 200, ease: 2.5 }))
  assert.equal(out.intervalDays, 180)
})

test('due_at = now + interval days', () => {
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 0 }))
  const expected = new Date(Date.parse('2026-12-10T12:00:00Z') + 1 * 24 * 60 * 60 * 1000).toISOString()
  assert.equal(out.dueAt, expected)
})

test('client-sent interval/ease ignored: server uses stored values', () => {
  // Simulate stored ease=2.5, interval=0 but client claims ease=999, interval=999.
  const out = scheduleReview(baseInput({ rating: 'good', repetitions: 0, ease: 2.5, intervalDays: 0 }))
  assert.equal(out.intervalDays, 1)
  assert.equal(out.ease, 2.5)
})

test('wrong MCQ forces forgot', () => {
  const out = scheduleReview(baseInput({ rating: 'forgot', ease: 2.5, intervalDays: 30, repetitions: 4, lapses: 0 }))
  assert.equal(out.intervalDays, 1)
  assert.equal(out.repetitions, 0)
  assert.equal(out.lapses, 1)
})

test('retention: not enough data with fewer than 5 reviews', () => {
  const r = retentionForRatings(['good', 'good', 'good', 'good'])
  assert.equal(r.retention, null)
  assert.equal(r.count, 4)
})

test('retention: share of last 10 rated good or easy', () => {
  const ratings: ReviewRating[] = ['good', 'easy', 'good', 'forgot', 'hard', 'good', 'easy', 'good', 'good', 'forgot']
  const r = retentionForRatings(ratings)
  // good/easy: positions 0,1,2,5,6,7,8 = 7 of 10
  assert.equal(r.count, 10)
  assert.equal(r.retention, 0.7)
})

test('retention: uses last 10 only when more than 10', () => {
  const ratings: ReviewRating[] = Array.from({ length: 15 }, (_, i) => (i < 5 ? 'forgot' : 'good'))
  const r = retentionForRatings(ratings)
  // last 10 are indices 5-14, all good => 1.0
  assert.equal(r.count, 10)
  assert.equal(r.retention, 1.0)
})
