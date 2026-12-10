import type { GeneratedQuestion } from './quiz-gen'

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

const QUIZ_CACHE_TTL_MS = 10 * 60 * 1000

// In-memory cache for identical quiz requests (topic, level, count) so they
// are not regenerated within 10 minutes. Keyed by "topicId|level|count".
const quizCache = new Map<string, CacheEntry<GeneratedQuestion[]>>()

export function getQuizCache(
  topicId: string | null,
  level: number | null,
  count: number,
): GeneratedQuestion[] | null {
  const key = `${topicId ?? 'null'}|${level ?? 'null'}|${count}`
  const entry = quizCache.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    quizCache.delete(key)
    return null
  }
  return entry.value
}

export function setQuizCache(
  topicId: string | null,
  level: number | null,
  count: number,
  value: GeneratedQuestion[],
): void {
  const key = `${topicId ?? 'null'}|${level ?? 'null'}|${count}`
  quizCache.set(key, { value, expiresAt: Date.now() + QUIZ_CACHE_TTL_MS })
}

export function clearQuizCache(topicId: string | null): void {
  const prefix = `${topicId ?? 'null'}|`
  for (const key of quizCache.keys()) {
    if (key.startsWith(prefix)) quizCache.delete(key)
  }
}
