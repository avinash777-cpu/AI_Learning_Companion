import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  ListChecks,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react'
import { LevelBadge, LEVEL_LABELS } from '../../components/LevelBadge'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { openDocumentPage } from '../../lib/document'
import type { DifficultyLevel, Misconception, Quiz, SubmitResult } from '../../lib/types'
import { pageLabel } from '../../lib/types'
import { percent } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

type Phase = 'setup' | 'quiz' | 'submitting' | 'results'
type Difficulty = 'easy' | 'medium' | 'hard'

type DiagnosisState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: Misconception[] }

interface FollowupUiState {
  open: boolean
  selected: string | null
  submitting: boolean
  lastCorrect: boolean | null
  simpler: string | null
  suggestNotes: boolean
}

const CATEGORY_LABELS: Record<Misconception['category'], string> = {
  conceptual: 'Conceptual',
  careless: 'Careless slip',
  guess: 'Guess',
  unclear: 'Unclear',
}

function confidenceLabel(confidence: Misconception['confidence']): string {
  return `${confidence[0].toUpperCase()}${confidence.slice(1)} confidence`
}

const COUNTS = [3, 5, 8, 10]
const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard']
const LEVELS: DifficultyLevel[] = [1, 2, 3]

// Quiz start-screen draft. Persists across panel opens/closes within a session so the
// user's question count, difficulty and level choice are never reset by re-renders,
// panel reopen or prefetching. Deep links only pre-select on a fresh draft.
const quizDraft: {
  topicId: string | null
  count: number
  difficulty: Difficulty
  level: DifficultyLevel | null
} = { topicId: null, count: 5, difficulty: 'medium', level: null }

function verdictFor(score: number): string {
  if (score >= 0.9) return 'Excellent — you have this down.'
  if (score >= 0.75) return 'Solid work — a few details to tighten up.'
  if (score >= 0.5) return 'Getting there — review the misses below.'
  return 'Worth another pass — start with the notes for the missed topics.'
}

function formatMcqAnswer(answer: string, options?: string[] | null): string {
  if (!answer) return '—'
  if (options) {
    if (/^[0-3]$/.test(answer)) return options[Number(answer)] ?? answer
    if (/^[A-D]$/i.test(answer)) {
      return options[answer.toUpperCase().charCodeAt(0) - 65] ?? answer
    }
  }
  return answer
}

export function QuizPanel() {
  const {
    activeDocId,
    activeDocument,
    topics,
    topicLevels,
    quizTopicId,
    quizLevel,
    closePanel,
    addToast,
    openPanel,
    refreshStats,
    refreshTopics,
    refreshDashboard,
    refreshRoadmap,
    refreshLevels,
    refreshRecommendations,
    refreshMisconceptions,
    dismissMisconception,
  } = useApp()

  const [phase, setPhase] = useState<Phase>('setup')
  const [topicId, setTopicId] = useState<string | null>(() => {
    return quizDraft.topicId ?? quizTopicId ?? null
  })
  const [count, setCount] = useState<number>(() => quizDraft.count ?? 5)
  const [difficulty, setDifficulty] = useState<Difficulty>(() => quizDraft.difficulty ?? 'medium')
  const [level, setLevel] = useState<DifficultyLevel | null>(() => {
    if (quizDraft.level != null) return quizDraft.level
    return quizLevel ?? null
  })
  const [quiz, setQuiz] = useState<Quiz | null>(null)
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [result, setResult] = useState<SubmitResult | null>(null)
  const [busy, setBusy] = useState(false)
  const diagnosisRun = useRef(0)
  const [diagnosis, setDiagnosis] = useState<DiagnosisState>({ status: 'idle' })
  const [followupUi, setFollowupUi] = useState<Record<string, FollowupUiState>>({})
  const [streamError, setStreamError] = useState<string | null>(null)
  const [streamDone, setStreamDone] = useState(false)
  const streamStartTime = useRef<number | null>(null)
  const streamTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  const selectedLevel = topicId
    ? topicLevels.find((item) => item.topicId === topicId) ?? null
    : null

  const generate = useCallback(
    async (topicOverride?: string | null, retryQuestionIds?: string[]) => {
      if (!activeDocId) {
        addToast('error', 'Upload a document first.')
        return
      }
      // Cancel any previous stream timeout.
      if (streamTimeout.current) {
        clearTimeout(streamTimeout.current)
        streamTimeout.current = null
      }
      setStreamError(null)
      setStreamDone(false)
      streamStartTime.current = Date.now()
      setBusy(true)
      try {
        const stream = api.generateQuizStream({
          documentId: activeDocId,
          topicId: retryQuestionIds ? null : (topicOverride ?? topicId),
          retryQuestionIds,
          count: retryQuestionIds ? Math.min(retryQuestionIds.length, 15) : count,
          difficulty,
          ...(level != null ? { level } : {}),
        })

        // 30s timeout with a clear message and Retry button.
        streamTimeout.current = setTimeout(() => {
          setStreamError('Quiz generation is taking longer than expected. Click Retry to try again.')
          setBusy(false)
        }, 30_000)

        let firstQuestion = true
        let questionCount = 0

        for await (const event of stream) {
          if (event.type === 'error') {
            setStreamError(event.message)
            setBusy(false)
            if (streamTimeout.current) {
              clearTimeout(streamTimeout.current)
              streamTimeout.current = null
            }
            return
          }
          if (event.type === 'question') {
            if (firstQuestion) {
              firstQuestion = false
              setQuiz({ id: '', questions: [event.question] })
              setPhase('quiz')
              setIndex(0)
              setAnswers({})
              setResult(null)
              setDiagnosis({ status: 'idle' })
              setFollowupUi({})
            } else {
              setQuiz((current) => ({
                id: current?.id ?? '',
                questions: [...(current?.questions ?? []), event.question],
              }))
            }
            questionCount += 1
          }
          if (event.type === 'done') {
            questionCount = event.questionCount
            if (event.quizId) setQuiz((current) => (current ? { ...current, id: event.quizId } : current))
            setStreamDone(true)
            if (streamTimeout.current) {
              clearTimeout(streamTimeout.current)
              streamTimeout.current = null
            }
            break
          }
        }

        if (streamError) return
        if (questionCount === 0) {
          addToast('error', 'No valid questions were generated. Try again.')
          return
        }
      } catch (error) {
        setStreamError((error as Error).message)
        addToast('error', (error as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [activeDocId, topicId, count, difficulty, level, addToast],
  )

  // Clear a stale preselected topic when the active document changes or a document is
  // removed, so a topic from a previous document is never sent to the generate endpoint.
  useEffect(() => {
    if (topicId && topics.length > 0 && !topics.some((item) => item.id === topicId)) {
      setTopicId(null)
      quizDraft.topicId = null
      setLevel(null)
      quizDraft.level = null
    }
  }, [topicId, topics, activeDocId])

  const current = quiz?.questions[index] ?? null

  const runDiagnosis = useCallback(
    async (attemptId: string) => {
      diagnosisRun.current += 1
      const runId = diagnosisRun.current
      setDiagnosis({ status: 'loading' })
      setFollowupUi({})
      try {
        const data = await api.diagnoseAttempt(attemptId)
        if (diagnosisRun.current !== runId) return
        setDiagnosis({ status: 'ready', items: data.misconceptions })
        await refreshMisconceptions()
      } catch (error) {
        if (diagnosisRun.current !== runId) return
        setDiagnosis({
          status: 'error',
          message:
            (error as Error).message ||
            'We could not analyze these answers. Please try again.',
        })
      }
    },
    [refreshMisconceptions],
  )

  const openFollowup = (id: string) => {
    setFollowupUi((prev) => ({
      ...prev,
      [id]: {
        open: true,
        selected: prev[id]?.selected ?? null,
        submitting: false,
        lastCorrect: prev[id]?.lastCorrect ?? null,
        simpler: prev[id]?.simpler ?? null,
        suggestNotes: prev[id]?.suggestNotes ?? false,
      },
    }))
  }

  const selectFollowup = (id: string, value: string) => {
    setFollowupUi((prev) => ({
      ...prev,
      [id]: {
        open: true,
        selected: value,
        submitting: false,
        lastCorrect: prev[id]?.lastCorrect ?? null,
        simpler: prev[id]?.simpler ?? null,
        suggestNotes: prev[id]?.suggestNotes ?? false,
      },
    }))
  }

  const submitFollowup = async (item: Misconception) => {
    const state = followupUi[item.id]
    if (!state || state.selected == null || state.submitting) return
    const answer = state.selected
    setFollowupUi((prev) => ({ ...prev, [item.id]: { ...state, submitting: true } }))
    try {
      const response = await api.answerMisconception(item.id, answer)
      setDiagnosis((prev) =>
        prev.status === 'ready'
          ? {
              status: 'ready',
              items: prev.items.map((entry) =>
                entry.id === item.id ? response.misconception : entry,
              ),
            }
          : prev,
      )
      const nextFollowup = response.misconception.followup
      const canRetry =
        !response.correct && Boolean(nextFollowup) && nextFollowup?.answered === false
      setFollowupUi((prev) => ({
        ...prev,
        [item.id]: {
          open: canRetry,
          selected: null,
          submitting: false,
          lastCorrect: response.correct,
          simpler: response.simplerExplanation,
          suggestNotes: response.suggestNotes,
        },
      }))
      if (response.correct) {
        addToast('success', 'Misconception cleared.')
      } else if (response.suggestNotes) {
        addToast('info', 'Review the notes for this topic to lock it in.')
      }
      await refreshMisconceptions()
    } catch (error) {
      addToast('error', (error as Error).message)
      setFollowupUi((prev) => ({ ...prev, [item.id]: { ...state, submitting: false } }))
    }
  }

  const dismissItem = async (item: Misconception) => {
    try {
      await dismissMisconception(item.id)
      setDiagnosis((prev) =>
        prev.status === 'ready'
          ? { status: 'ready', items: prev.items.filter((entry) => entry.id !== item.id) }
          : prev,
      )
      setFollowupUi((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    } catch {
      // Toast handled by the context.
    }
  }

  const submit = useCallback(async () => {
    if (!quiz) return
    setPhase('submitting')
    try {
      const payload = quiz.questions.map((question) => ({
        questionId: question.id,
        answer: answers[question.id] ?? '',
      }))
      const submitted = await api.submitQuiz(quiz.id, payload)
      setResult(submitted)
      setDiagnosis({ status: 'idle' })
      setFollowupUi({})
      setPhase('results')
      if (submitted.results.some((item) => !item.correct)) {
        void runDiagnosis(submitted.attemptId)
      }
      await Promise.all([
        refreshStats(),
        refreshTopics(activeDocId),
        refreshDashboard(),
        refreshRoadmap(),
        refreshLevels(activeDocId),
        refreshRecommendations(activeDocId),
      ])
    } catch (error) {
      addToast('error', (error as Error).message)
      setPhase('quiz')
    }
  }, [
    quiz,
    answers,
    refreshStats,
    refreshTopics,
    refreshDashboard,
    refreshRoadmap,
    refreshLevels,
    refreshRecommendations,
    activeDocId,
    addToast,
    runDiagnosis,
  ])

  const advance = useCallback(() => {
    if (!quiz || !current) return
    if (!answers[current.id]?.trim()) return
    if (index < quiz.questions.length - 1) setIndex((value) => value + 1)
    else void submit()
  }, [quiz, current, answers, index, submit])

  useEffect(() => {
    if (phase !== 'quiz' || !quiz) return
    const handler = (event: KeyboardEvent) => {
      const question = quiz.questions[index]
      if (!question) return

      if (question.type === 'mcq' && ['1', '2', '3', '4'].includes(event.key)) {
        const option = Number(event.key) - 1
        if (question.options && option < question.options.length) {
          setAnswers((currentAnswers) => ({ ...currentAnswers, [question.id]: String(option) }))
        }
      }

      if (event.key === 'Enter') {
        const target = event.target as HTMLElement
        if (target.tagName === 'TEXTAREA' && event.shiftKey) return
        event.preventDefault()
        advance()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [phase, quiz, index, advance])

  const progress = useMemo(() => {
    if (!quiz || quiz.questions.length === 0) return 0
    const answeredCurrent = current && answers[current.id]?.trim() ? 1 : 0
    return ((index + answeredCurrent) / quiz.questions.length) * 100
  }, [quiz, index, current, answers])

  const reset = () => {
    diagnosisRun.current += 1
    setPhase('setup')
    setQuiz(null)
    setResult(null)
    setAnswers({})
    setIndex(0)
    setLevel(quizDraft.level ?? quizLevel ?? null)
    setDiagnosis({ status: 'idle' })
    setFollowupUi({})
  }

  const correctResults = useMemo(
    () => result?.results.filter((item) => item.correct) ?? [],
    [result],
  )
  const wrongResults = useMemo(
    () => result?.results.filter((item) => !item.correct) ?? [],
    [result],
  )
  const correctCount = correctResults.length

  const topicBreakdown = useMemo(() => {
    if (!result) return []
    const rows = new Map<
      string,
      { topicId: string | null; name: string; total: number; correct: number }
    >()
    for (const item of result.results) {
      const key = item.topicId ?? 'general'
      const row = rows.get(key) ?? {
        topicId: item.topicId ?? null,
        name: item.topicId
          ? topics.find((topic) => topic.id === item.topicId)?.name ?? 'Topic'
          : 'General',
        total: 0,
        correct: 0,
      }
      row.total += 1
      if (item.correct) row.correct += 1
      rows.set(key, row)
    }
    return [...rows.values()]
  }, [result, topics])

  const retryWrong = useCallback(async () => {
    const ids = result?.results.filter((item) => !item.correct).map((item) => item.questionId) ?? []
    if (ids.length === 0) return
    await generate(null, ids)
  }, [result, generate])

  return (
    <PanelShell
      title="Quiz"
      icon={ListChecks}
      side="left"
      center onClose={closePanel}
      headerExtra={
        phase === 'results' ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={reset}>
            New
          </button>
        ) : null
      }
    >
      {phase === 'setup' && (
        <div className="flex flex-col gap-4">
          <div>
            <label className="label" htmlFor="quiz-topic">
              Topic
            </label>
            <select
              id="quiz-topic"
              className="field"
              value={topicId ?? ''}
              onChange={(event) => {
                const next = event.target.value || null
                setTopicId(next)
                quizDraft.topicId = next
                setLevel(null)
                quizDraft.level = null
              }}
            >
              <option value="">All topics</option>
              {topics.map((topic) => (
                <option key={topic.id} value={topic.id}>
                  {topic.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <span className="label">Questions</span>
            <div className="flex flex-wrap gap-1.5">
              {COUNTS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`btn btn-sm ${count === value ? 'btn-primary' : ''}`}
                  onClick={() => {
                    quizDraft.count = value
                    setCount(value)
                  }}
                  aria-pressed={count === value}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="label">Difficulty</span>
            <div className="flex flex-wrap gap-1.5">
              {DIFFICULTIES.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`btn btn-sm capitalize ${difficulty === value ? 'btn-primary' : ''}`}
                  onClick={() => {
                    quizDraft.difficulty = value
                    setDifficulty(value)
                  }}
                  aria-pressed={difficulty === value}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          {topicId && (
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="label">Practice level</span>
                {selectedLevel && (
                  <span className="tiny muted">
                    Current: {LEVEL_LABELS[selectedLevel.level]}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={`btn btn-sm ${level === null ? 'btn-primary' : ''}`}
                  onClick={() => {
                    quizDraft.level = null
                    setLevel(null)
                  }}
                  aria-pressed={level === null}
                >
                  {level === null ? `Auto: ${LEVEL_LABELS[selectedLevel?.level ?? 2]}` : 'Auto'}
                </button>
                {LEVELS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`btn btn-sm ${level === value ? 'btn-primary' : ''}`}
                    onClick={() => {
                      quizDraft.level = value
                      setLevel(value)
                    }}
                    aria-pressed={level === value}
                  >
                    {LEVEL_LABELS[value]}
                  </button>
                ))}
              </div>
              <p className="tiny muted mt-1">
                Auto mixes in review questions at your current level.
              </p>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary mt-1 w-full"
            onClick={() => void generate()}
            disabled={busy || !activeDocId}
          >
            {busy ? (
              <Loader2 size={15} strokeWidth={1.5} className="spin" />
            ) : (
              <Sparkles size={15} strokeWidth={1.5} />
            )}
            Generate quiz
          </button>

          {!activeDocId && <p className="text-xs muted">Upload a PDF or PowerPoint first.</p>}
        </div>
      )}

      {phase === 'quiz' && quiz && (
        <div className="flex flex-col gap-4">
          {streamError && (
            <div className="glass-soft p-3">
              <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--weak)' }}>
                <AlertTriangle size={14} strokeWidth={1.5} className="mt-[1px] shrink-0" />
                {streamError}
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setStreamError(null)
                  setStreamDone(false)
                  void generate()
                }}
              >
                <RefreshCw size={14} strokeWidth={1.5} />
                Retry
              </button>
            </div>
          )}
          {!streamDone && (
            <div className="glass-soft p-3 flex items-center gap-3">
              <Loader2 size={16} strokeWidth={1.5} className="spin" style={{ color: 'var(--amber)' }} />
              <span className="text-xs">
                Generating question {Math.min(quiz.questions.length, count)} of {count}…
              </span>
            </div>
          )}
          <div>
            <div className="mb-2 flex items-center justify-between text-[11px] muted">
              <span>
                Question {index + 1} of {quiz.questions.length}
              </span>
              <span className="uppercase tracking-wide">
                {current?.type === 'mcq' ? 'Multiple choice' : 'Short answer'}
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>

          {current && (
            <>
              <p className="text-sm leading-relaxed">{current.question}</p>

              {current.type === 'mcq' && current.options && (
                <div className="flex flex-col gap-2">
                  {current.options.map((option, optionIndex) => {
                    const selected = answers[current.id] === String(optionIndex)
                    return (
                      <button
                        key={optionIndex}
                        type="button"
                        onClick={() =>
                          setAnswers((currentAnswers) => ({
                            ...currentAnswers,
                            [current.id]: String(optionIndex),
                          }))
                        }
                        className="flex items-start gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors"
                        style={{
                          border: `1px solid ${selected ? 'var(--amber)' : 'rgba(255,255,255,.16)'}`,
                          background: selected ? 'rgba(246,181,109,.14)' : 'rgba(255,255,255,.04)',
                        }}
                      >
                        <span
                          className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px]"
                          style={{
                            background: selected ? 'var(--amber)' : 'rgba(255,255,255,.1)',
                            color: selected ? 'var(--navy-950)' : 'var(--text-dim)',
                          }}
                        >
                          {optionIndex + 1}
                        </span>
                        <span>{option}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {current.type === 'short' && (
                <textarea
                  className="field resize-none"
                  style={{ height: 108, paddingTop: 12 }}
                  placeholder="Type your answer…"
                  value={answers[current.id] ?? ''}
                  onChange={(event) =>
                    setAnswers((currentAnswers) => ({
                      ...currentAnswers,
                      [current.id]: event.target.value,
                    }))
                  }
                  aria-label="Your answer"
                />
              )}
            </>
          )}
          {current && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setIndex((value) => Math.max(0, value - 1))}
                disabled={index === 0}
              >
                Back
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={advance}
                disabled={
                  !answers[current.id]?.trim() ||
                  (index === quiz.questions.length - 1 && !streamDone)
                }
              >
                {index === quiz.questions.length - 1 ? 'Finish' : 'Next'}
                <ArrowRight size={15} strokeWidth={1.5} />
              </button>
            </div>
          )}
          {current && (
            <p className="tiny muted">Keys 1–4 select an option · Enter continues</p>
          )}
        </div>
      )}

      {phase === 'submitting' && (
        <div className="flex flex-col items-center gap-3 py-10 text-xs muted">
          <Loader2 size={22} strokeWidth={1.5} className="spin" style={{ color: 'var(--amber)' }} />
          Grading your answers…
        </div>
      )}

      {phase === 'results' && result && (
        <div className="flex flex-col gap-4">
          <div className="glass-soft p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="tiny uppercase tracking-wide muted">Score</p>
                <p className="mt-1 text-4xl font-medium" style={{ fontFamily: 'var(--font-heading)' }}>
                  {percent(result.score)}
                </p>
                <p className="tiny muted mt-1">
                  {correctCount} of {result.results.length} correct
                </p>
              </div>
              <span
                className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                style={{
                  background:
                    result.score >= 0.75
                      ? 'rgba(127,214,176,.2)'
                      : result.score >= 0.5
                        ? 'rgba(246,181,109,.2)'
                        : 'rgba(239,123,123,.2)',
                  color:
                    result.score >= 0.75
                      ? 'var(--strong)'
                      : result.score >= 0.5
                        ? 'var(--amber)'
                        : 'var(--weak)',
                }}
              >
                {result.score >= 0.75 ? (
                  <Check size={16} strokeWidth={2} />
                ) : (
                  <AlertTriangle size={16} strokeWidth={1.5} />
                )}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed muted">{verdictFor(result.score)}</p>
          </div>

          {result.levels && result.levels.length > 0 && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">Your level</p>
              <div className="mt-2 flex flex-col gap-3">
                {result.levels.map((update) => (
                  <div key={update.topicId}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium">{update.topic}</span>
                      <LevelBadge
                        level={update.level}
                        showLabel
                        trend={
                          update.change === 'up'
                            ? 'up'
                            : update.change === 'down'
                              ? 'down'
                              : 'steady'
                        }
                      />
                      {update.change !== 'none' && (
                        <span className={`level-change level-change-${update.change}`}>
                          {update.change === 'up' ? 'Leveled up' : 'Leveled down'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed muted">{update.reason}</p>
                    <p className="tiny muted mt-1">
                      {update.change !== 'none'
                        ? 'Cooldown started — your next answers build the next window.'
                        : update.answersNeeded > 0
                          ? `Next change after ${update.answersNeeded} more answer${
                              update.answersNeeded === 1 ? '' : 's'
                            }.`
                          : 'Your next answers decide the level.'}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {topicBreakdown.length > 0 && result.results.some((item) => item.topicId) && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">By topic</p>
              <div className="mt-2 flex flex-col gap-2">
                {topicBreakdown.map((row) => {
                  const pct = row.total > 0 ? Math.round((row.correct / row.total) * 100) : 0
                  return (
                    <div key={row.topicId ?? 'general'} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs">{row.name}</span>
                      <span className="tiny muted">
                        {row.correct}/{row.total}
                      </span>
                      <span className="progress-track shrink-0" style={{ width: 64 }}>
                        <span className="progress-fill block" style={{ width: `${pct}%` }} />
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {wrongResults.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="tiny uppercase tracking-wide muted">
                Review · {wrongResults.length} to fix
              </p>
              {wrongResults.map((item) => {
                const itemNumber =
                  result.results.findIndex((entry) => entry.questionId === item.questionId) + 1
                const topicName = item.topicId
                  ? topics.find((topic) => topic.id === item.topicId)?.name ?? 'this topic'
                  : null
                return (
                  <div key={item.questionId} className="glass-soft p-3">
                    <div className="flex items-start gap-2">
                      <span
                        className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                        style={{ background: 'rgba(239,123,123,.2)', color: 'var(--weak)' }}
                      >
                        <X size={12} strokeWidth={2} />
                      </span>
                      <div className="min-w-0">
                        <p className="tiny uppercase tracking-wide muted">
                          Question {itemNumber} · {item.type === 'mcq' ? 'Multiple choice' : 'Short answer'}
                        </p>
                        <p className="mt-1 text-xs leading-relaxed">{item.question}</p>

                        <div className="mt-2 flex flex-col gap-1">
                          <p className="tiny muted">
                            Your answer:{' '}
                            <span style={{ color: 'var(--weak)' }}>
                              {item.type === 'mcq'
                                ? formatMcqAnswer(item.answer, item.options)
                                : item.answer || '—'}
                            </span>
                          </p>
                          <p className="tiny muted">
                            Correct answer:{' '}
                            <span style={{ color: 'var(--strong)' }}>
                              {item.type === 'mcq' && item.options && item.correctIndex != null
                                ? item.options[item.correctIndex]
                                : item.referenceAnswer || '—'}
                            </span>
                          </p>
                        </div>

                        {item.feedback && (
                          <p className="mt-2 text-[11px] leading-relaxed muted">{item.feedback}</p>
                        )}
                        {item.explanation && item.explanation !== item.feedback && (
                          <p className="mt-1 text-[11px] leading-relaxed muted">
                            {item.explanation}
                          </p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {item.sourcePage != null && (
                            <button
                              type="button"
                              className="source-chip"
                              onClick={() =>
                                void openDocumentPage(activeDocument?.storage_path, item.sourcePage)
                              }
                            >
                              <ChevronRight size={10} strokeWidth={1.5} />
                              {pageLabel(activeDocument?.name, item.sourcePage)}
                            </button>
                          )}
                          {item.topicId && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => openPanel('learn', { topicId: item.topicId ?? undefined })}
                              title={topicName ? `Read the notes for ${topicName}` : undefined}
                            >
                              <BookOpen size={13} strokeWidth={1.5} />
                              Read the notes for this topic
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {wrongResults.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="tiny uppercase tracking-wide muted">Why you got this wrong</p>
                {diagnosis.status === 'loading' && (
                  <span
                    className="flex items-center gap-1 tiny muted"
                    role="status"
                    aria-live="polite"
                  >
                    <Loader2 size={11} strokeWidth={1.5} className="spin" />
                    Analyzing…
                  </span>
                )}
              </div>

              {diagnosis.status === 'loading' && (
                <div
                  className="glass-soft flex items-center gap-2 p-3 text-xs muted"
                  role="status"
                  aria-live="polite"
                >
                  <Loader2 size={14} strokeWidth={1.5} className="spin" />
                  Analyzing your answers to pinpoint the misconception…
                </div>
              )}

              {diagnosis.status === 'error' && (
                <div className="glass-soft p-3">
                  <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--weak)' }}>
                    <AlertTriangle size={14} strokeWidth={1.5} className="mt-[1px] shrink-0" />
                    <span>{diagnosis.message}</span>
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost mt-2"
                    onClick={() => {
                      if (result) void runDiagnosis(result.attemptId)
                    }}
                  >
                    <RefreshCw size={13} strokeWidth={1.5} />
                    Retry
                  </button>
                </div>
              )}

              {diagnosis.status === 'ready' && diagnosis.items.length === 0 && (
                <div className="glass-soft p-3 text-xs muted">
                  No misconception patterns to review.
                </div>
              )}

              {diagnosis.status === 'ready' &&
                diagnosis.items.map((item) => {
                  const ui = followupUi[item.id]
                  const followup = item.followup
                  const resolved = item.status === 'resolved'
                  const showOptions = Boolean(
                    followup && !followup.answered && (ui?.open || ui?.lastCorrect === false),
                  )
                  const mustReadNotes =
                    Boolean(ui?.suggestNotes) ||
                    (item.status === 'persisting' &&
                      Boolean(followup?.answered) &&
                      (followup?.round ?? 0) >= 2)
                  return (
                    <div key={item.id} className="glass-soft p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          <span className="text-xs font-medium leading-snug">
                            {item.concept}
                          </span>
                          <span className={`mis-chip mis-chip-${item.category}`}>
                            {CATEGORY_LABELS[item.category]}
                          </span>
                          <span className="mis-confidence">
                            {confidenceLabel(item.confidence)}
                          </span>
                        </div>
                        {!resolved && (
                          <button
                            type="button"
                            className="icon-btn shrink-0"
                            aria-label={`Dismiss misconception: ${item.concept}`}
                            title="Dismiss"
                            onClick={() => void dismissItem(item)}
                          >
                            <X size={13} strokeWidth={1.5} />
                          </button>
                        )}
                      </div>

                      <p className="mt-2 text-xs leading-relaxed">{item.diagnosis}</p>
                      <p className="mt-1 text-[11px] leading-relaxed muted">
                        {item.explanation}
                      </p>

                      {(item.sourcePage != null || item.statsNote) && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {item.sourcePage != null && (
                            <button
                              type="button"
                              className="source-chip"
                              onClick={() =>
                                void openDocumentPage(
                                  activeDocument?.storage_path,
                                  item.sourcePage,
                                )
                              }
                            >
                              <ChevronRight size={10} strokeWidth={1.5} />
                              {pageLabel(activeDocument?.name, item.sourcePage)}
                            </button>
                          )}
                          {item.statsNote && (
                            <span className="tiny muted">
                              {item.statsNote.strength === 'weak'
                                ? 'Weak spot'
                                : item.statsNote.strength === 'moderate'
                                  ? 'Moderate'
                                  : 'Strong'}{' '}
                              on {item.statsNote.topicName ?? 'this topic'} ·{' '}
                              {item.statsNote.questionsAnswered} answers
                            </span>
                          )}
                        </div>
                      )}

                      {resolved ? (
                        <div className="mis-cleared mt-3" role="status">
                          <CheckCircle2 size={14} strokeWidth={1.75} />
                          Misconception cleared
                        </div>
                      ) : (
                        <div className="mt-3 flex flex-col gap-2">
                          {ui?.simpler && (
                            <p className="mis-simpler text-[11px] leading-relaxed">
                              {ui.simpler}
                            </p>
                          )}

                          {followup && !followup.answered && !showOptions && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost self-start"
                              onClick={() => openFollowup(item.id)}
                            >
                              <Brain size={13} strokeWidth={1.5} />
                              Check my understanding
                            </button>
                          )}

                          {showOptions && followup && (
                            <div
                              className="mis-followup"
                              role="group"
                              aria-label={`Follow-up check for ${item.concept}`}
                            >
                              <p className="text-xs leading-relaxed">{followup.question}</p>
                              <div className="mt-2 flex flex-col gap-1.5">
                                {followup.options.map((option, optionIndex) => {
                                  const value = String(optionIndex)
                                  const selected = ui?.selected === value
                                  return (
                                    <button
                                      key={`${item.id}-${followup.round}-${optionIndex}`}
                                      type="button"
                                      className={`mis-option${selected ? ' is-selected' : ''}`}
                                      aria-pressed={selected}
                                      disabled={ui?.submitting}
                                      onClick={() => selectFollowup(item.id, value)}
                                    >
                                      <span className="mis-option-key">{optionIndex + 1}</span>
                                      <span>{option}</span>
                                    </button>
                                  )
                                })}
                              </div>
                              <button
                                type="button"
                                className="btn btn-sm btn-primary mt-2 self-start"
                                disabled={ui?.selected == null || Boolean(ui?.submitting)}
                                onClick={() => void submitFollowup(item)}
                              >
                                {ui?.submitting ? (
                                  <Loader2 size={13} strokeWidth={1.5} className="spin" />
                                ) : (
                                  <Check size={13} strokeWidth={1.75} />
                                )}
                                Check answer
                              </button>
                            </div>
                          )}

                          {mustReadNotes && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost self-start"
                              onClick={() =>
                                item.topicId &&
                                openPanel('learn', { topicId: item.topicId })
                              }
                              disabled={!item.topicId}
                            >
                              <BookOpen size={13} strokeWidth={1.5} />
                              Read the notes for this topic
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>
          )}

          {wrongResults.length === 0 && (
            <div className="glass-soft p-4 text-center text-xs muted">
              No misses to review — every question was correct.
            </div>
          )}

          {correctResults.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="tiny uppercase tracking-wide muted">
                Correct · {correctResults.length}
              </p>
              {correctResults.map((item) => (
                <details key={item.questionId} className="glass-soft px-3 py-2">
                  <summary className="flex cursor-pointer list-none items-center gap-2 text-xs">
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                      style={{ background: 'rgba(127,214,176,.2)', color: 'var(--strong)' }}
                    >
                      <Check size={10} strokeWidth={2} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.question}</span>
                  </summary>
                  <div className="mt-2 border-t border-white/10 pt-2">
                    <p className="tiny muted">
                      Your answer:{' '}
                      <span className="text-white">
                        {item.type === 'mcq'
                          ? formatMcqAnswer(item.answer, item.options)
                          : item.answer || '—'}
                      </span>
                    </p>
                    {item.explanation && (
                      <p className="mt-1 text-[11px] leading-relaxed muted">{item.explanation}</p>
                    )}
                    {item.sourcePage != null && (
                      <button
                        type="button"
                        className="source-chip mt-2"
                        onClick={() =>
                          void openDocumentPage(activeDocument?.storage_path, item.sourcePage)
                        }
                      >
                        <ChevronRight size={10} strokeWidth={1.5} />
                        {pageLabel(activeDocument?.name, item.sourcePage)}
                      </button>
                    )}
                  </div>
                </details>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {wrongResults.length > 0 && (
              <button
                type="button"
                className="btn btn-primary w-full"
                onClick={() => void retryWrong()}
                disabled={busy}
              >
                {busy ? (
                  <Loader2 size={15} strokeWidth={1.5} className="spin" />
                ) : (
                  <RotateCcw size={15} strokeWidth={1.5} />
                )}
                Retry wrong questions ({wrongResults.length})
              </button>
            )}
            <button
              type="button"
              className={`btn w-full ${wrongResults.length > 0 ? 'btn-ghost' : 'btn-primary'}`}
              onClick={reset}
            >
              Start another quiz
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}
