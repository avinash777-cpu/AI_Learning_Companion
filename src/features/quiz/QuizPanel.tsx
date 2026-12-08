import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  ListChecks,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { openDocumentPage } from '../../lib/document'
import type { Quiz, SubmitResult } from '../../lib/types'
import { pageLabel } from '../../lib/types'
import { percent } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

type Phase = 'setup' | 'quiz' | 'submitting' | 'results'
type Difficulty = 'easy' | 'medium' | 'hard'

const COUNTS = [3, 5, 8, 10]
const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard']

export function QuizPanel() {
  const {
    activeDocId,
    activeDocument,
    topics,
    quizTopicId,
    closePanel,
    addToast,
    refreshStats,
    refreshTopics,
    refreshDashboard,
    refreshRoadmap,
  } = useApp()

  const [phase, setPhase] = useState<Phase>('setup')
  const [topicId, setTopicId] = useState<string | null>(quizTopicId)
  const [count, setCount] = useState(5)
  const [difficulty, setDifficulty] = useState<Difficulty>('medium')
  const [quiz, setQuiz] = useState<Quiz | null>(null)
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [result, setResult] = useState<SubmitResult | null>(null)
  const [busy, setBusy] = useState(false)
  const autoRan = useRef(false)

  const generate = useCallback(
    async (topicOverride?: string | null) => {
      if (!activeDocId) {
        addToast('error', 'Upload a document first.')
        return
      }
      setBusy(true)
      try {
        const generated = await api.generateQuiz({
          documentId: activeDocId,
          topicId: topicOverride ?? topicId,
          count,
          difficulty,
        })
        if (generated.questions.length === 0) {
          addToast('error', 'No valid questions were generated. Try again.')
          return
        }
        setQuiz(generated)
        setIndex(0)
        setAnswers({})
        setResult(null)
        setPhase('quiz')
      } catch (error) {
        addToast('error', (error as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [activeDocId, topicId, count, difficulty, addToast],
  )

  useEffect(() => {
    if (quizTopicId && activeDocId && !autoRan.current) {
      autoRan.current = true
      void generate(quizTopicId)
    }
  }, [quizTopicId, activeDocId, generate])

  const current = quiz?.questions[index] ?? null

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
      setPhase('results')
      await Promise.all([
        refreshStats(),
        refreshTopics(activeDocId),
        refreshDashboard(),
        refreshRoadmap(),
      ])
    } catch (error) {
      addToast('error', (error as Error).message)
      setPhase('quiz')
    }
  }, [quiz, answers, refreshStats, refreshTopics, refreshDashboard, refreshRoadmap, activeDocId, addToast])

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
    setPhase('setup')
    setQuiz(null)
    setResult(null)
    setAnswers({})
    setIndex(0)
  }

  return (
    <PanelShell
      title="Quiz"
      icon={ListChecks}
      side="left"
      onClose={closePanel}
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
              onChange={(event) => setTopicId(event.target.value || null)}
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
            <div className="flex gap-1.5">
              {COUNTS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`btn btn-sm ${count === value ? 'btn-primary' : ''}`}
                  onClick={() => setCount(value)}
                  aria-pressed={count === value}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="label">Difficulty</span>
            <div className="flex gap-1.5">
              {DIFFICULTIES.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`btn btn-sm capitalize ${difficulty === value ? 'btn-primary' : ''}`}
                  onClick={() => setDifficulty(value)}
                  aria-pressed={difficulty === value}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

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

      {phase === 'quiz' && current && quiz && (
        <div className="flex flex-col gap-4">
          <div>
            <div className="mb-2 flex items-center justify-between text-[11px] muted">
              <span>
                Question {index + 1} of {quiz.questions.length}
              </span>
              <span className="uppercase tracking-wide">
                {current.type === 'mcq' ? 'Multiple choice' : 'Short answer'}
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>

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
              disabled={!answers[current.id]?.trim()}
            >
              {index === quiz.questions.length - 1 ? 'Finish' : 'Next'}
              <ArrowRight size={15} strokeWidth={1.5} />
            </button>
          </div>

          <p className="tiny muted">Keys 1–4 select an option · Enter continues</p>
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
          <div className="glass-soft p-4 text-center">
            <p className="tiny uppercase tracking-wide muted">Score</p>
            <p className="mt-1 text-4xl font-medium" style={{ fontFamily: 'var(--font-heading)' }}>
              {percent(result.score)}
            </p>
            <p className="tiny muted mt-1">
              {result.results.filter((item) => item.correct).length} of {result.results.length}{' '}
              correct
            </p>
          </div>

          <div className="flex flex-col gap-3">
            {result.results.map((item, itemIndex) => (
              <div key={item.questionId} className="glass-soft p-3">
                <div className="flex items-start gap-2">
                  <span
                    className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: item.correct ? 'rgba(127,214,176,.2)' : 'rgba(239,123,123,.2)',
                      color: item.correct ? 'var(--strong)' : 'var(--weak)',
                    }}
                  >
                    {item.correct ? (
                      <Check size={12} strokeWidth={2} />
                    ) : (
                      <X size={12} strokeWidth={2} />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs leading-relaxed">
                      <span className="muted">{itemIndex + 1}.</span> {item.question}
                    </p>

                    {item.type === 'mcq' && item.options && (
                      <p className="tiny mt-1 muted">
                        Your answer:{' '}
                        <span className="text-white">
                          {item.answer !== ''
                            ? (item.options[Number(item.answer)] ?? '—')
                            : '—'}
                        </span>
                        {!item.correct && item.correctIndex != null && (
                          <>
                            {' · '}Correct:{' '}
                            <span style={{ color: 'var(--strong)' }}>
                              {item.options[item.correctIndex]}
                            </span>
                          </>
                        )}
                      </p>
                    )}

                    {item.type === 'short' && (
                      <p className="tiny mt-1 muted">
                        Your answer: <span className="text-white">{item.answer || '—'}</span>
                      </p>
                    )}

                    {item.type === 'short' && (
                      <p className="tiny mt-1 muted">
                        Reference: <span style={{ color: 'var(--strong)' }}>{item.referenceAnswer}</span>
                      </p>
                    )}

                    <p className="mt-1 text-[11px] leading-relaxed muted">{item.feedback || item.explanation}</p>

                    <div className="mt-1 flex items-center gap-2">
                          {item.sourcePage != null && (
                            <button
                              type="button"
                              className="source-chip"
                              onClick={() => void openDocumentPage(activeDocument?.storage_path, item.sourcePage)}
                            >
                              <ChevronRight size={10} strokeWidth={1.5} />
                              {pageLabel(activeDocument?.name, item.sourcePage)}
                            </button>
                          )}
                      {item.score < 1 && !item.correct && (
                        <span className="tiny" style={{ color: 'var(--weak)' }}>
                          <AlertTriangle size={10} strokeWidth={1.5} className="inline" /> Review this
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <button type="button" className="btn btn-primary w-full" onClick={reset}>
            Start another quiz
          </button>
        </div>
      )}
    </PanelShell>
  )
}
