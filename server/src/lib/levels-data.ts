import { supabaseAdmin } from './supabase'
import {
  summarizeLevel,
  toLevel,
  levelLabel,
} from './levels'
import type { HistoryAnswer, Level, LevelChange, LevelState, LevelTrend } from './levels'

interface TopicRow {
  id: string
  name: string
  document_id: string
}

interface LevelRow {
  topic_id: string
  level: number
  answers_since_change: number
  last_change: LevelChange
  updated_at: string
}

interface StatRow {
  topic_id: string
  accuracy: number | string
  questions_answered: number | string
}

interface NoteRow {
  topic_id: string
  read_at: string | null
}

interface MisconceptionRow {
  id: string
  topic_id: string | null
  concept: string | null
  status: string
}

interface QuestionRow {
  id: string
  topic_id: string | null
  difficulty: number | null
}

interface AnswerRow {
  question_id: string
  answer: string | null
  correct: boolean
  score: number | string
  attempts: { created_at: string } | { created_at: string }[] | null
}

export interface LevelSnapshot {
  topicId: string
  topicName: string
  documentId: string
  level: Level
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

function attemptCreatedAt(row: AnswerRow): string | null {
  const relation = row.attempts
  if (!relation) return null
  if (Array.isArray(relation)) return relation[0]?.created_at ?? null
  return relation.created_at ?? null
}

export async function loadUserAnswerHistory(
  userId: string,
): Promise<Map<string, HistoryAnswer[]>> {
  const history = new Map<string, HistoryAnswer[]>()

  const { data: questionRows, error: questionError } = await supabaseAdmin
    .from('questions')
    .select('id, topic_id, difficulty')
    .eq('user_id', userId)
  if (questionError) throw new Error(questionError.message)

  const questions = (questionRows ?? []) as QuestionRow[]
  const questionMap = new Map(questions.map((question) => [question.id, question]))
  if (questions.length === 0) return history

  const { data: answerRows, error: answerError } = await supabaseAdmin
    .from('attempt_answers')
    .select('question_id, answer, correct, score, attempts(created_at)')
    .eq('user_id', userId)
    .in(
      'question_id',
      questions.map((question) => question.id),
    )
  if (answerError) throw new Error(answerError.message)

  for (const row of (answerRows ?? []) as unknown as AnswerRow[]) {
    const question = questionMap.get(row.question_id)
    if (!question?.topic_id) continue
    const createdAt = attemptCreatedAt(row)
    if (!createdAt) continue
    const answer: HistoryAnswer = {
      questionId: row.question_id,
      difficulty: toLevel(question.difficulty),
      score: Number(row.score) || 0,
      correct: Boolean(row.correct),
      blank: !(row.answer ?? '').trim(),
      createdAt,
    }
    const list = history.get(question.topic_id) ?? []
    list.push(answer)
    history.set(question.topic_id, list)
  }

  return history
}

export async function getTopicLevelState(userId: string, topicId: string): Promise<LevelState> {
  const { data, error } = await supabaseAdmin
    .from('topic_levels')
    .select('level, answers_since_change, last_change')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return { level: 2, answersSinceChange: 0, lastChange: 'none' }
  const row = data as { level: number; answers_since_change: number; last_change: LevelChange }
  return {
    level: toLevel(row.level) ?? 2,
    answersSinceChange: Number(row.answers_since_change) || 0,
    lastChange: row.last_change ?? 'none',
  }
}

export async function saveTopicLevel(
  userId: string,
  topicId: string,
  input: {
    level: Level
    answersSinceChange: number
    lastChange: LevelChange
    reason: string
    changed: boolean
  },
): Promise<void> {
  const { data: existing } = await supabaseAdmin
    .from('topic_levels')
    .select('last_change, updated_at')
    .eq('user_id', userId)
    .eq('topic_id', topicId)
    .maybeSingle()

  const previous = existing as { last_change: LevelChange; updated_at: string } | null
  const lastChange = input.changed ? input.lastChange : previous?.last_change ?? 'none'
  const updatedAt = input.changed
    ? new Date().toISOString()
    : previous?.updated_at ?? new Date().toISOString()

  const { error } = await supabaseAdmin.from('topic_levels').upsert(
    {
      user_id: userId,
      topic_id: topicId,
      level: input.level,
      answers_since_change: input.answersSinceChange,
      last_change: lastChange,
      reason: input.reason,
      updated_at: updatedAt,
    },
    { onConflict: 'user_id,topic_id' },
  )
  if (error) throw new Error(error.message)
}

function isWithin24Hours(iso: string | null | undefined, now: number): boolean {
  if (!iso) return false
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return false
  return now - time < 24 * 60 * 60 * 1000
}

export async function computeLevelSnapshots(
  userId: string,
  documentId?: string | null,
): Promise<LevelSnapshot[]> {
  let topicsQuery = supabaseAdmin
    .from('topics')
    .select('id, name, document_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
  if (documentId) topicsQuery = topicsQuery.eq('document_id', documentId)

  const { data: topicRows, error: topicError } = await topicsQuery
  if (topicError) throw new Error(topicError.message)
  const topics = (topicRows ?? []) as TopicRow[]
  if (topics.length === 0) return []

  const topicIds = topics.map((topic) => topic.id)
  const [levelRes, statRes, noteRes, misRes, history] = await Promise.all([
    supabaseAdmin
      .from('topic_levels')
      .select('topic_id, level, answers_since_change, last_change, updated_at')
      .eq('user_id', userId)
      .in('topic_id', topicIds),
    supabaseAdmin
      .from('topic_stats')
      .select('topic_id, accuracy, questions_answered')
      .eq('user_id', userId)
      .in('topic_id', topicIds),
    supabaseAdmin
      .from('topic_notes')
      .select('topic_id, read_at')
      .eq('user_id', userId)
      .in('topic_id', topicIds),
    supabaseAdmin
      .from('misconceptions')
      .select('id, topic_id, concept, status')
      .eq('user_id', userId)
      .in('topic_id', topicIds)
      .in('status', ['open', 'persisting']),
    loadUserAnswerHistory(userId),
  ])

  const levelMap = new Map<string, LevelRow>(
    ((levelRes.data ?? []) as LevelRow[]).map((row) => [row.topic_id, row]),
  )
  const statMap = new Map<string, StatRow>(
    ((statRes.data ?? []) as StatRow[]).map((row) => [row.topic_id, row]),
  )
  const readMap = new Map<string, boolean>(
    ((noteRes.data ?? []) as NoteRow[]).map((row) => [row.topic_id, Boolean(row.read_at)]),
  )
  const misMap = new Map<string, { id: string; concept: string }[]>()
  for (const row of (misRes.data ?? []) as MisconceptionRow[]) {
    if (!row.topic_id) continue
    const list = misMap.get(row.topic_id) ?? []
    list.push({ id: row.id, concept: row.concept ?? 'this idea' })
    misMap.set(row.topic_id, list)
  }

  const now = Date.now()
  return topics.map((topic) => {
    const row = levelMap.get(topic.id)
    const state: LevelState = {
      level: toLevel(row?.level) ?? 2,
      answersSinceChange: Number(row?.answers_since_change) || 0,
      lastChange: row?.last_change ?? 'none',
    }
    const misconceptions = misMap.get(topic.id) ?? []
    const summary = summarizeLevel({
      state,
      history: history.get(topic.id) ?? [],
      hasOpenMisconception: misconceptions.length > 0,
      now,
    })
    const stat = statMap.get(topic.id)
    const trend: LevelTrend =
      state.lastChange !== 'none' && isWithin24Hours(row?.updated_at, now)
        ? state.lastChange
        : 'steady'
    return {
      topicId: topic.id,
      topicName: topic.name,
      documentId: topic.document_id,
      level: state.level,
      label: levelLabel(state.level),
      trend,
      lastChange: state.lastChange,
      reason: summary.reason,
      answersNeeded: summary.answersNeeded,
      answersSinceChange: state.answersSinceChange,
      accuracy: summary.accuracy,
      statAccuracy: stat ? Number(stat.accuracy) || 0 : null,
      answered: stat ? Number(stat.questions_answered) || 0 : 0,
      currentLevelAnswerCount: summary.currentLevelAnswerCount,
      hasOpenMisconception: misconceptions.length > 0,
      openMisconceptions: misconceptions,
      read: readMap.get(topic.id) ?? false,
      updatedAt: row?.updated_at ?? new Date().toISOString(),
    }
  })
}
