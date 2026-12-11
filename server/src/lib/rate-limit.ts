import type { NextFunction, Request, Response } from 'express'
import { env } from '../env'

interface Window {
  count: number
  resetAt: number
}

const buckets = new Map<string, Window>()

function keyFor(req: Request): string {
  // Key by the authenticated user id when available; fall back to the IP
  // address for unauthenticated requests, then to a shared anon bucket.
  return req.userId ?? req.ip ?? 'anon'
}

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyFor(req)
    const now = Date.now()
    let window = buckets.get(key)
    if (!window || now > window.resetAt) {
      window = { count: 1, resetAt: now + windowMs }
      buckets.set(key, window)
    } else {
      window.count += 1
    }

    if (window.count > maxRequests) {
      res.setHeader('Retry-After', Math.ceil((window.resetAt - now) / 1000).toString())
      res.status(429).json({
        error: 'Rate limit exceeded. Please retry shortly.',
        retryAfter: Math.ceil((window.resetAt - now) / 1000),
      })
      return
    }
    next()
  }
}

export function pruneRateLimitBuckets(): void {
  const now = Date.now()
  for (const [key, window] of buckets.entries()) {
    if (now > window.resetAt) buckets.delete(key)
  }
}

export const rateLimitPresets = {
  documents: () => rateLimit(env.RATE_LIMIT_DOCUMENTS_PER_MIN, 60_000),
  chat: () => rateLimit(env.RATE_LIMIT_CHAT_PER_MIN, 60_000),
  quizzes: () => rateLimit(env.RATE_LIMIT_QUIZ_PER_MIN, 60_000),
  exams: () => rateLimit(env.RATE_LIMIT_EXAMS_PER_MIN, 60_000),
  topics: () => rateLimit(env.RATE_LIMIT_TOPICS_PER_MIN, 60_000),
}
