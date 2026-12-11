export type ReviewRating = 'forgot' | 'hard' | 'good' | 'easy'

export interface ReviewItem {
  id: string
  user_id: string
  topic_id: string
  document_id: string
  flashcard_id: string | null
  question_id: string | null
  kind: 'flashcard' | 'question'
  ease: number
  interval_days: number
  repetitions: number
  lapses: number
  due_at: string
  last_rating: ReviewRating | null
  last_reviewed_at: string | null
  created_at: string
}

export interface ReviewLogEntry {
  id: string
  user_id: string
  review_item_id: string | null
  topic_id: string
  rating: ReviewRating
  interval_before: number | null
  interval_after: number | null
  reviewed_at: string
  correct: boolean | null
}

export interface Flashcard {
  id: string
  user_id: string
  topic_id: string
  document_id: string
  front: string
  back: string
  source_page: number | null
  source_kind: string
  created_at: string
}

export interface DueItem extends ReviewItem {
  topicName: string
  sourceLabel: string
  intervalPreviews: Record<ReviewRating, number>
}

export interface ReviewSummary {
  dueNow: number
  dueToday: number
  dueThisWeek: number
  perTopic: { topicId: string; topicName: string; due: number; retention: number | null }[]
  nextDue: string | null
  forecast14d: { date: string; due: number }[]
}

export interface RateInput {
  rating: ReviewRating
  answer?: string | null
}

export interface RateOutput {
  item: ReviewItem
  log: ReviewLogEntry
  correct: boolean | null
  schedule: {
    ease: number
    intervalDays: number
    repetitions: number
    dueAt: string
  }
}

export interface FlashcardGenerateOutput {
  created: number
  topicId: string
}

export interface ReviewQuizItem {
  id: string
  kind: 'flashcard' | 'question'
  question: string
  options: string[] | null
  correctIndex: number | null
  referenceAnswer: string
  explanation: string
  sourcePage: number | null
  topicId: string
  topicName: string
}

export interface ReviewQuizOutput {
  quizId: string
  questions: ReviewQuizItem[]
}
