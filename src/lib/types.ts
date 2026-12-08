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

export interface QuizQuestion {
  id: string
  question: string
  type: QuestionType
  options?: string[] | null
  topicId?: string | null
  sourcePage?: number | null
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
