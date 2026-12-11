export type DocStatus = 'uploading' | 'processing' | 'ready' | 'failed'

export interface DocumentRow {
  id: string
  user_id: string
  name: string
  storage_path: string
  size_bytes: number | null
  status: DocStatus
  error: string | null
  page_count: number | null
  created_at: string
  updated_at: string
}

export function documentTypeOf(name: string): 'pdf' | 'pptx' {
  return name.toLowerCase().endsWith('.pptx') ? 'pptx' : 'pdf'
}

export function pageLabel(docName: string | null | undefined, page: number | null): string {
  const type = docName ? documentTypeOf(docName) : 'pdf'
  const prefix = type === 'pptx' ? 'Slide' : 'p.'
  const pageText = page != null ? String(page) : '?'
  return `${prefix} ${pageText}`
}

export interface Topic {
  id: string
  user_id: string
  document_id: string
  name: string
  summary: string | null
  created_at: string
}

export interface TopicStat {
  id: string
  user_id: string
  topic_id: string
  accuracy: number
  attempts: number
  questions_answered: number
  correct_count: number
  updated_at: string
}

export interface RoadmapStep {
  id: string
  topicId: string | null
  topic: string
  why: string
  review: string
  pages: number[]
  quizSize: number
  estimatedMinutes: number
  done: boolean
}

export interface Roadmap {
  id: string
  user_id: string
  document_id: string | null
  steps: RoadmapStep[]
  created_at: string
}

export interface Source {
  documentName: string
  page: number | null
  snippet: string
}

export interface TopicNoteSection {
  heading: string
  body: string
  source_page: number
}

export interface TopicNotesContent {
  overview: string
  key_points: string[]
  sections: TopicNoteSection[]
  definitions: { term: string; meaning: string }[]
  examples: string[]
  common_mistakes: string[]
  quick_recap: string[]
  simple?: TopicNotesContent | null
}

export interface TopicNote {
  id: string
  topic_id: string
  document_id: string
  content: TopicNotesContent
  source_pages: number[]
  read_at: string | null
  created_at: string
}

export interface ChatMessage {
  id: string
  user_id: string
  document_id: string | null
  role: 'user' | 'assistant'
  content: string
  sources: Source[] | null
  created_at: string
}

export type QuestionType = 'mcq' | 'short'

export type DifficultyLevel = 1 | 2 | 3
export type LevelChange = 'up' | 'down' | 'none'
export type LevelTrend = 'up' | 'down' | 'steady'

export interface QuizQuestion {
  id: string
  question: string
  type: QuestionType
  options?: string[] | null
  topicId?: string | null
  sourcePage?: number | null
  difficulty?: DifficultyLevel | null
}

export interface TopicLevel {
  topicId: string
  topicName: string
  documentId: string
  level: DifficultyLevel
  label: string
  trend: LevelTrend
  lastChange: LevelChange
  reason: string
  answersNeeded: number
  answersSinceChange: number
  accuracy: number
  statAccuracy: number | null
  answered: number
  currentLevelAnswerCount: number
  hasOpenMisconception: boolean
  openMisconceptions: { id: string; concept: string }[]
  read: boolean
  updatedAt: string
}

export interface LevelUpdate {
  topicId: string
  topic: string
  previousLevel: DifficultyLevel
  level: DifficultyLevel
  label: string
  change: LevelChange
  reason: string
  answersNeeded: number
  answersSinceChange: number
}

export type RecommendationType =
  | 'review_now'
  | 'review_notes_simple'
  | 'clear_misconception'
  | 'quiz_foundation'
  | 'quiz_core'
  | 'quiz_challenge'
  | 'move_on'

export interface Recommendation {
  type: RecommendationType
  topicId: string
  topic: string
  reason: string
  target: {
    panel: 'learn' | 'quiz' | 'gaps' | 'review'
    topicId: string
    level?: DifficultyLevel
    misconceptionId?: string
  }
}

export interface Quiz {
  id: string
  questions: QuizQuestion[]
}

export interface AttemptResult {
  questionId: string
  topicId?: string | null
  question: string
  type: QuestionType
  answer: string
  correct: boolean
  score: number
  feedback: string
  explanation: string
  referenceAnswer: string
  sourcePage: number | null
  options?: string[] | null
  correctIndex?: number | null
}

export interface SubmitResult {
  attemptId: string
  score: number
  results: AttemptResult[]
  levels?: LevelUpdate[]
}

export type Strength = 'strong' | 'moderate' | 'weak' | 'unassessed'

export interface StudyDay {
  date: string
  minutes: number
  events: number
}

export interface DashboardData {
  attempts: { score: number; created_at: string }[]
  stats: (TopicStat & { topic: Topic | null })[]
  activity: StudyDay[]
  streak: number
}

export type MisconceptionCategory = 'conceptual' | 'careless' | 'guess' | 'unclear'
export type MisconceptionConfidence = 'low' | 'medium' | 'high'
export type MisconceptionStatus = 'open' | 'persisting' | 'resolved' | 'dismissed'

export interface MisconceptionFollowup {
  question: string
  options: string[]
  answered: boolean
  round: number
}

export interface MisconceptionStatsNote {
  strength: 'weak' | 'moderate' | 'strong'
  accuracy: number
  questionsAnswered: number
  topicName: string | null
}

export interface Misconception {
  id: string
  attemptId: string
  documentId: string
  topicId: string | null
  questionId: string | null
  concept: string
  category: MisconceptionCategory
  confidence: MisconceptionConfidence
  diagnosis: string
  explanation: string
  sourcePage: number | null
  status: MisconceptionStatus
  followup: MisconceptionFollowup | null
  simplerExplanation: string | null
  resolvedAt: string | null
  createdAt: string
  statsNote: MisconceptionStatsNote | null
}

export interface DiagnoseResult {
  attemptId: string
  misconceptions: Misconception[]
}

export interface FollowupResult {
  correct: boolean
  resolved: boolean
  suggestNotes: boolean
  simplerExplanation: string | null
  misconception: Misconception
}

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

export interface DueItem extends ReviewItem {
  topicId: string
  topicName: string
  sourceLabel: string
  dueAt: string
  intervalDays: number
  ease: number
  repetitions: number
  intervalPreviews: Record<ReviewRating, number>
  front: string | null
  back: string | null
  question: string | null
  options: string[] | null
  correctIndex?: number | null
  referenceAnswer?: string | null
  explanation?: string | null
  sourcePage: number | null
}

export interface ReviewSummary {
  dueNow: number
  dueToday: number
  dueThisWeek: number
  newCards: number
  perTopic: { topicId: string; topicName: string; due: number; retention: number | null }[]
  nextDue: string | null
  forecast14d: { date: string; due: number }[]
}

export interface Flashcard {
  id: string
  front: string
  back: string
  sourcePage: number | null
  sourceKind: string
}

export interface FlashcardGenerateOutput {
  created: number
  topicId: string
}

export interface RateOutput {
  item: ReviewItem
  correct: boolean | null
  schedule: { ease: number; intervalDays: number; repetitions: number; dueAt: string }
}

export interface ReviewQuizItem {
  id: string
  kind: 'question'
  question: string
  options: string[] | null
  correctIndex?: number | null
  referenceAnswer?: string | null
  explanation?: string | null
  sourcePage: number | null
  topicId: string
  topicName: string
  reviewItemId: string | null
  questionId: string
}

export interface ReviewQuizOutput {
  quizId: string
  questions: ReviewQuizItem[]
}

export type ExamDifficulty = 'easy' | 'mixed' | 'hard'

export interface ExamPlan {
  id: string
  user_id: string
  title: string
  exam_date: string | null
  prep_hours_per_week: number | null
  duration_minutes: number
  question_count: number
  difficulty_mix: Record<string, number>
  topic_ids: string[]
  document_ids: string[]
  created_at: string
}

export interface ExamAttempt {
  id: string
  planId: string | null
  title: string | null
  status: 'in_progress' | 'submitted' | 'expired'
  startedAt: string | null
  deadlineAt: string | null
  submittedAt: string | null
  durationSeconds: number | null
  score: number | null
  maxScore: number | null
  percentage: number | null
}

export interface ExamQuestion {
  id: string
  question: string
  type: 'mcq' | 'short'
  options: string[] | null
  topicId: string | null
  sourcePage: number | null
  difficulty: number | null
}

export interface ExamAttemptResult {
  questionRef: string
  question: string
  type: 'mcq' | 'short'
  topicId: string | null
  difficulty: number | null
  answer: string
  correct: boolean
  score: number
  maxScore: number
  feedback: string
  approximate: boolean
  sourceLabel: string
  timeSpentSeconds: number | null
}

export interface ExamReport {
  total: number
  maxScore: number
  percentage: number
  timeUsedSeconds: number
  timeAllowedSeconds: number
  timePercentage: number
  perTopic: { topicId: string; topicName: string; accuracy: number; score: number; maxScore: number; percentage: number }[]
  perDifficulty: { level: number; accuracy: number; total: number }[]
  weakSections: { topicId: string; topicName: string; percentage: number }[]
  reviseList: { topicId: string; topicName: string; percentage: number; suggestedHours: number | null }[]
  questionReview: {
    questionRef: string
    question: string
    type: 'mcq' | 'short'
    topicId: string | null
    difficulty: number | null
    studentAnswer: string
    correct: boolean
    score: number
    maxScore: number
    feedback: string
    approximate: boolean
    correctAnswer: string
    explanation: string
    sourceLabel: string
    timeSpentSeconds: number | null
  }[]
  trend: { previousExams: number; trend: 'up' | 'down' | 'steady'; change: number }
  openMisconceptions: { topicId: string; topicName: string; count: number }[]
  overdueReviews: { topicId: string; topicName: string; due: number }[]
  suggestedHours: number | null
}

export interface ExamStartOutput {
  attemptId: string
  deadlineAt: string
  questionCount: number
  questions: ExamQuestion[]
}

export interface ExamSubmitOutput {
  attemptId: string
  status: 'submitted' | 'expired'
  score: number
  maxScore: number
  percentage: number
  report: ExamReport
  results: ExamAttemptResult[]
}

export interface ExamListOutput {
  plans: ExamPlan[]
  attempts: ExamAttempt[]
}
