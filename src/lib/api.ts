import { supabase } from './supabase'
import type {
  DiagnoseResult,
  DifficultyLevel,
  DueItem,
  FollowupResult,
  FlashcardGenerateOutput,
  Misconception,
  Quiz,
  QuizQuestion,
  RateOutput,
  Recommendation,
  ReviewQuizOutput,
  ReviewRating,
  ReviewSummary,
  Source,
  SubmitResult,
  TopicLevel,
  TopicNote,
} from './types'

const PROCESS_TIMEOUT_MS = 180_000

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? ''

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Please sign in first.')
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string; message?: string }
    return body.error ?? body.message ?? `Request failed (${response.status})`
  } catch {
    return `Request failed (${response.status})`
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await authHeaders()
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  })
  if (!response.ok) throw new Error(await errorMessage(response))
  return (await response.json()) as T
}

export const api = {
  processDocument(documentId: string, signal?: AbortSignal) {
    return request<{ ok: true; topics: number; chunks: number }>('/api/documents/process', {
      method: 'POST',
      body: JSON.stringify({ documentId }),
      // Never leave the UI spinning forever if the API stalls.
      signal: signal ?? AbortSignal.timeout(PROCESS_TIMEOUT_MS),
    })
  },

  deleteDocument(documentId: string) {
    return request<{
      ok: true
      removed: string
      cleaned: Record<string, number>
      storageRemoved: boolean
    }>(`/api/documents/${documentId}`, { method: 'DELETE' })
  },

  generateQuiz(input: {
    documentId: string
    topicId?: string | null
    retryQuestionIds?: string[]
    count: number
    difficulty: 'easy' | 'medium' | 'hard'
    level?: DifficultyLevel | null
  }) {
    return request<Quiz>('/api/quizzes/generate', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },

  async *generateQuizStream(input: {
    documentId: string
    topicId?: string | null
    retryQuestionIds?: string[]
    count: number
    difficulty: 'easy' | 'medium' | 'hard'
    level?: DifficultyLevel | null
  }): AsyncGenerator<{ type: 'question'; question: QuizQuestion; index: number } | { type: 'done'; quizId: string; questionCount: number } | { type: 'error'; message: string }, void, unknown> {
    const { data: session } = await supabase.auth.getSession()
    const token = session.session?.access_token
    if (!token) throw new Error('Please sign in first.')

    const body = {
      documentId: input.documentId,
      topicId: input.topicId ?? null,
      retryQuestionIds: input.retryQuestionIds,
      count: input.count,
      difficulty: input.difficulty,
      ...(input.level != null ? { level: input.level } : {}),
    }

    const response = await fetch(`${BASE}/api/quizzes/generate/stream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '')
      throw new Error(text || `Request failed (${response.status})`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        for (const event of events) {
          const line = event.split('\n').find((l) => l.startsWith('data:'))
          if (!line) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          try {
            const parsed = JSON.parse(payload) as {
              type?: string
              question?: QuizQuestion
              index?: number
              quizId?: string
              questionCount?: number
              message?: string
            }
            if (parsed.type === 'question' && parsed.question) {
              yield { type: 'question', question: parsed.question, index: parsed.index ?? 0 }
            } else if (parsed.type === 'done' && parsed.quizId) {
              yield { type: 'done', quizId: parsed.quizId, questionCount: parsed.questionCount ?? 0 }
              return
            } else if (parsed.type === 'error') {
              yield { type: 'error', message: parsed.message ?? 'Quiz generation failed.' }
              return
            }
          } catch {
            // Ignore malformed frames.
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  },

  submitQuiz(quizId: string, answers: { questionId: string; answer: string }[]) {
    return request<SubmitResult>(`/api/quizzes/${quizId}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers }),
    })
  },

  diagnoseAttempt(attemptId: string) {
    return request<DiagnoseResult>(`/api/attempts/${attemptId}/diagnose`, {
      method: 'POST',
    })
  },

  answerMisconception(id: string, answer: string) {
    return request<FollowupResult>(`/api/misconceptions/${id}/followup`, {
      method: 'POST',
      body: JSON.stringify({ answer }),
    })
  },

  listMisconceptions(topicId?: string) {
    const query = topicId ? `?topicId=${encodeURIComponent(topicId)}` : ''
    return request<{ misconceptions: Misconception[] }>(`/api/misconceptions${query}`)
  },

  dismissMisconception(id: string) {
    return request<{ ok: true }>(`/api/misconceptions/${id}/dismiss`, {
      method: 'POST',
    })
  },

  generateRoadmap(documentId: string) {
    return request<{ id: string }>('/api/roadmap/generate', {
      method: 'POST',
      body: JSON.stringify({ documentId }),
    })
  },

  getTopicNotes(topicId: string) {
    return request<{ notes: TopicNote }>(`/api/topics/${topicId}/notes`)
  },

  generateTopicNotes(topicId: string, refresh = false, simple = false) {
    const params = new URLSearchParams()
    if (refresh) params.set('refresh', '1')
    if (simple) params.set('style', 'simple')
    const query = params.toString()
    return request<{ notes: TopicNote; cached: boolean }>(
      `/api/topics/${topicId}/notes${query ? `?${query}` : ''}`,
      { method: 'POST' },
    )
  },

  getTopicLevels(documentId?: string | null) {
    const query = documentId ? `?documentId=${encodeURIComponent(documentId)}` : ''
    return request<{ levels: TopicLevel[] }>(`/api/topics/levels${query}`)
  },

  getRecommendations(documentId?: string | null) {
    const query = documentId ? `?documentId=${encodeURIComponent(documentId)}` : ''
    return request<{ recommendations: Recommendation[] }>(`/api/recommendations${query}`)
  },

  markTopicNotesRead(topicId: string) {
    return request<{ read_at: string }>(`/api/topics/${topicId}/notes/read`, {
      method: 'POST',
    })
  },

  getReviewsDue(limit = 20, topicId?: string | null) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (topicId) query.set('topicId', topicId)
    return request<{ due: DueItem[] }>(`/api/reviews/due?${query}`)
  },

  getReviewsSummary() {
    return request<ReviewSummary>('/api/reviews/summary')
  },

  rateReviewItem(id: string, body: { rating: ReviewRating; answer?: string | null }) {
    return request<RateOutput>(`/api/reviews/${id}/rate`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  generateFlashcards(topicId: string) {
    return request<FlashcardGenerateOutput>(`/api/topics/${topicId}/flashcards/generate`, {
      method: 'POST',
    })
  },

  backfillFlashcards(documentId: string) {
    return request<{ ok: boolean; created: number; topics: unknown[]; errors: unknown[] }>(
      `/api/documents/${documentId}/flashcards/backfill`,
      { method: 'POST' },
    )
  },

  getReviewsNew(limit = 20, topicId?: string | null) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (topicId) query.set('topicId', topicId)
    return request<{ newCards: DueItem[] }>(`/api/reviews/new?${query}`)
  },

  undoReviewItem(id: string) {
    return request<{ item: DueItem; schedule: { ease: number; intervalDays: number; repetitions: number; dueAt: string } }>(
      `/api/reviews/${id}/undo`,
      { method: 'POST' },
    )
  },

  createExamPlan(input: {
    title: string
    examDate?: string | null
    prepHoursPerWeek?: number | null
    documentIds: string[]
    topicIds: string[]
    questionCount: number
    durationMinutes: number
    difficulty: 'easy' | 'mixed' | 'hard'
  }) {
    return request<{ plan: any; timeline: unknown }>('/api/exams/plan', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },

  async startExam(planId: string): Promise<{
    attemptId: string
    deadlineAt: string
    questionCount: number
    questions: any[]
  }> {
    // The server streams the exam as Server-Sent Events so the client can render
    // questions as soon as they are ready. Parse the stream instead of expecting JSON.
    const headers = await authHeaders()
    const response = await fetch(`${BASE}/api/exams/${planId}/start`, {
      method: 'POST',
      headers,
    })
    if (!response.ok || !response.body) {
      throw new Error(await errorMessage(response))
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const questions: any[] = []
    let result: { attemptId: string; deadlineAt: string; questionCount: number } | null = null

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        for (const event of events) {
          const line = event.split('\n').find((l) => l.startsWith('data:'))
          if (!line) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          try {
            const parsed = JSON.parse(payload) as {
              type?: string
              question?: any
              attemptId?: string
              deadlineAt?: string
              questionCount?: number
              message?: string
            }
            if (parsed.type === 'question' && parsed.question) {
              questions.push(parsed.question)
            } else if (parsed.type === 'done' && parsed.attemptId && parsed.deadlineAt) {
              result = {
                attemptId: parsed.attemptId,
                deadlineAt: parsed.deadlineAt,
                questionCount: parsed.questionCount ?? questions.length,
              }
            } else if (parsed.type === 'error') {
              throw new Error(parsed.message ?? 'Could not start exam.')
            }
          } catch (error) {
            if (error instanceof SyntaxError) continue
            throw error
          }
        }
      }
    } finally {
      reader.releaseLock()
    }

    if (!result) throw new Error('The exam did not start. Please try again.')
    return { ...result, questions }
  },

  saveExamAnswer(attemptId: string, body: { questionRef: string; answer: string; timeSpentSeconds?: number | null }) {
    return request<{ ok: true; questionRef: string; savedAt: string }>(
      `/api/exams/attempts/${attemptId}/answer`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  submitExam(attemptId: string) {
    return request<{ attemptId: string; status: string; score: number; maxScore: number; percentage: number; report: any; results: any[] }>(`/api/exams/attempts/${attemptId}/submit`, { method: 'POST' })
  },

  getExamAttempt(attemptId: string) {
    return request<{ attempt: any; questions: any[]; answers: any[]; report: any }>(`/api/exams/attempts/${attemptId}`)
  },

  listExams() {
    return request<{ plans: any[]; attempts: any[] }>('/api/exams')
  },

  createReviewQuiz(limit = 5) {
    return request<ReviewQuizOutput>('/api/reviews/quiz', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    })
  },

  async streamChat(
    input: { documentId: string; question: string },
    handlers: {
      onToken: (token: string) => void
      onSources: (sources: Source[]) => void
      onDone: () => void
      onError: (message: string) => void
    },
    signal?: AbortSignal,
  ): Promise<void> {
    const headers = await authHeaders()
    const response = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
      signal,
    })

    if (!response.ok || !response.body) {
      throw new Error(await errorMessage(response))
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''

        for (const event of events) {
          const line = event.split('\n').find((l) => l.startsWith('data:'))
          if (!line) continue
          const payload = line.slice(5).trim()
          if (!payload) continue
          if (payload === '[DONE]') {
            handlers.onDone()
            continue
          }
          try {
            const parsed = JSON.parse(payload) as {
              type?: string
              token?: string
              sources?: Source[]
              message?: string
            }
            if (parsed.type === 'token' && parsed.token) handlers.onToken(parsed.token)
            else if (parsed.type === 'sources' && parsed.sources) handlers.onSources(parsed.sources)
            else if (parsed.type === 'error' && parsed.message) handlers.onError(parsed.message)
            else if (parsed.type === 'done') handlers.onDone()
          } catch {
            // Ignore malformed keep-alive frames.
          }
        }
      }
      handlers.onDone()
    } catch (error) {
      if ((error as Error).name === 'AbortError') return
      handlers.onError((error as Error).message)
    }
  },
}
