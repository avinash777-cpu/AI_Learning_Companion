import type { NextFunction, Request, Response } from 'express'

interface Window {
  count: number
  resetAt: number
}

const buckets = new Map<string, Window>()

function keyFor(req: Request, route: string): string {
  const token = req.headers.authorization ?? 'anon'
  return route + ':' + token
}

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyFor(req, req.route?.path ?? req.url)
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
