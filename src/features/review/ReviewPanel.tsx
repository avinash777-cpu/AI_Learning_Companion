import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, Clock, Loader2, RefreshCw, RotateCcw, Sparkles } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import type { DueItem, ReviewRating } from '../../lib/types'
import { percent } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

type Phase = 'start' | 'review' | 'rating' | 'summary'

const RATINGS: { value: ReviewRating; label: string }[] = [
  { value: 'forgot', label: 'Forgot' },
  { value: 'hard', label: 'Hard' },
  { value: 'good', label: 'Good' },
  { value: 'easy', label: 'Easy' },
]

function intervalForRating(item: { ease: number; intervalDays: number; repetitions: number }, rating: ReviewRating): number {
  const { ease = 2.5, intervalDays = 0, repetitions = 0 } = item
  if (rating === 'forgot') return 1
  if (rating === 'hard') return Math.max(1, intervalDays * 1.2)
  if (rating === 'good') {
    if (repetitions === 0) return 1
    if (repetitions === 1) return 3
    return intervalDays * ease
  }
  if (repetitions === 0) return 3
  return intervalDays * ease * 1.3
}

function formatInterval(days: number): string {
  const rounded = Math.max(1, Math.round(days))
  if (rounded === 1) return '1 day'
  if (rounded < 30) return `${rounded} days`
  return `${Math.round(rounded / 30)} month${Math.round(rounded / 30) > 1 ? 's' : ''}`
}

type SessionCard = {
  id: string
  kind: 'flashcard' | 'question'
  topicId: string
  topicName: string
  front: string | null
  back: string | null
  question: string | null
  options: string[] | null
  correctIndex: number | null
  referenceAnswer: string | null
  explanation: string | null
  sourcePage: number | null
  sourceLabel: string
  ease: number
  intervalDays: number
  repetitions: number
}

function toSessionCard(item: DueItem): SessionCard {
  return {
    id: item.id,
    kind: item.kind,
    topicId: item.topicId,
    topicName: item.topicName,
    front: item.front ?? null,
    back: item.back ?? null,
    question: item.question ?? null,
    options: item.options ?? null,
    correctIndex: item.correctIndex ?? null,
    referenceAnswer: item.referenceAnswer ?? null,
    explanation: item.explanation ?? null,
    sourcePage: item.sourcePage ?? null,
    sourceLabel: item.sourceLabel,
    ease: item.ease ?? 2.5,
    intervalDays: item.intervalDays ?? 0,
    repetitions: item.repetitions ?? 0,
  }
}

export function ReviewPanel() {
  const { openPanel, closePanel, addToast } = useApp()

  const [phase, setPhase] = useState<Phase>('start')
  const [due, setDue] = useState<DueItem[]>([])
  const [newCards, setNewCards] = useState<SessionCard[]>([])
  const [index, setIndex] = useState(0)
  const [showingAnswer, setShowingAnswer] = useState(false)
  const [ratings, setRatings] = useState<Record<string, ReviewRating>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<{
    reviewed: number
    goodOrEasy: number
    nextDue: string | null
  } | null>(null)
  const [selectedOption, setSelectedOption] = useState<number | null>(null)
  const [sessionCards, setSessionCards] = useState<SessionCard[]>([])
  const loadRun = useRef(0)

  const current = sessionCards[index] ?? null
  const itemKind = current?.kind
  const isFlashcard = current?.kind === 'flashcard'

  const loadDue = useCallback(async () => {
    const id = ++loadRun.current
    setBusy(true)
    setError(null)
    try {
      const { due: items } = await api.getReviewsDue(20)
      if (id === loadRun.current) setDue(items)
    } catch (err) {
      if (id === loadRun.current) setError((err as Error).message || 'Could not load due reviews.')
    } finally {
      if (id === loadRun.current) setBusy(false)
    }
  }, [])

  const loadNew = useCallback(async () => {
    const id = ++loadRun.current
    setBusy(true)
    setError(null)
    try {
      const { newCards: cards } = await api.getReviewsNew(100)
      if (id === loadRun.current) {
        setNewCards((cards ?? []).map((c: any) => ({
          id: c.id,
          kind: 'flashcard',
          topicId: c.topicId,
          topicName: c.topicName,
          front: c.front ?? null,
          back: c.back ?? null,
          question: null,
          options: null,
          correctIndex: null,
          referenceAnswer: null,
          explanation: null,
          sourcePage: c.sourcePage ?? null,
          sourceLabel: c.topicName,
          ease: c.ease ?? 2.5,
          intervalDays: c.intervalDays ?? 0,
          repetitions: c.repetitions ?? 0,
        })))
      }
    } catch (err) {
      if (id === loadRun.current) setError((err as Error).message || 'Could not load new cards.')
    } finally {
      if (id === loadRun.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (phase === 'start') {
      void loadDue()
      void loadNew()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  const startSession = useCallback((cards: SessionCard[]) => {
    setSessionCards(cards)
    setIndex(0)
    setShowingAnswer(false)
    setRatings({})
    setSelectedOption(null)
    setSummary(null)
    setError(null)
    if (cards.length === 0) return
    setPhase('review')
  }, [])

  const startReview = async () => {
    if (due.length === 0) await loadDue()
    await new Promise((r) => setTimeout(r, 50))
    startSession(due.map(toSessionCard))
  }

  const studyNew = async () => {
    if (newCards.length === 0) await loadNew()
    await new Promise((r) => setTimeout(r, 50))
    startSession(newCards)
  }

  const showAnswer = () => {
    setShowingAnswer(true)
    setSelectedOption(null)
  }

  const selectOption = (option: number) => {
    setSelectedOption(option)
  }

  const currentCorrect = () => {
    if (!current || itemKind !== 'question') return null
    if (selectedOption == null || current.correctIndex == null) return null
    return selectedOption === current.correctIndex
  }

  const rate = async (rating: ReviewRating) => {
    if (!current) return
    setBusy(true)
    try {
      let answer: string | null = null
      if (itemKind === 'question' && current.options) {
        answer = selectedOption != null ? String(selectedOption) : ''
      }
      await api.rateReviewItem(current.id, { rating, answer })
      setRatings((prev) => ({ ...prev, [current.id]: rating }))
      setSelectedOption(null)
      setShowingAnswer(false)
      if (index >= sessionCards.length - 1) {
        await finishReview()
      } else {
        setIndex((i) => i + 1)
      }
    } catch (err) {
      setError((err as Error).message || 'Could not record your rating.')
    } finally {
      setBusy(false)
    }
  }

  const finishReview = async () => {
    let goodOrEasy = 0
    for (const item of sessionCards) {
      const r = ratings[item.id]
      if (r === 'good' || r === 'easy') goodOrEasy += 1
    }
    setSummary({ reviewed: sessionCards.length, goodOrEasy, nextDue: null })
    setPhase('summary')
    try {
      const summary = await api.getReviewsSummary()
      setSummary((prev) => (prev ? { ...prev, nextDue: summary.nextDue } : prev))
    } catch {
      // Ignore; summary still shows.
    }
  }

  const shortQuiz = async () => {
    setPhase('start')
    try {
      await api.createReviewQuiz(5)
      addToast('info', 'Short revision quiz created. Open the Quiz panel to take it.')
    } catch (err) {
      addToast('error', (err as Error).message || 'Could not create revision quiz.')
    }
    setPhase('summary')
  }

  const cardProgress = sessionCards.length > 0 ? `${index + 1} of ${sessionCards.length}` : '0 of 0'

  return (
    <PanelShell title="Review" icon={Clock} side="left" onClose={closePanel}>
      {phase === 'start' && (
        <div className="flex flex-col items-center gap-4 py-10 text-xs">
          {busy ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 size={16} strokeWidth={1.5} className="spin" style={{ color: 'var(--amber)' }} />
              <p className="muted">Loading reviews…</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-2">
              <p className="muted" style={{ color: 'var(--weak)' }}>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => void loadDue()}>
                <RefreshCw size={13} strokeWidth={1.5} />
                Retry
              </button>
            </div>
          ) : due.length === 0 && newCards.length === 0 ? (
            <div className="flex flex-col items-center gap-3">
              <p className="muted">No cards yet. Open a topic's notes to create flashcards.</p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3">
              {due.length > 0 && (
                <>
                  <p className="text-xs font-medium">
                    {due.length} review{ due.length === 1 ? '' : 's' } due
                  </p>
                  <button type="button" className="btn btn-primary" onClick={startReview}>
                    <Sparkles size={14} strokeWidth={1.5} />
                    Start review
                  </button>
                </>
              )}
              {newCards.length > 0 && (
                <>
                  <p className="text-xs font-medium">
                    {newCards.length} new card{ newCards.length === 1 ? '' : 's' }
                  </p>
                  <button type="button" className="btn btn-ghost" onClick={studyNew}>
                    <Sparkles size={14} strokeWidth={1.5} />
                    Study new cards now
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {phase === 'summary' && summary && (
        <div className="flex flex-col gap-4 py-6">
          <div className="glass-soft p-4">
            <p className="tiny uppercase tracking-wide muted">Review complete</p>
            <p className="mt-1 text-2xl font-medium">
              {summary.reviewed} card{summary.reviewed === 1 ? '' : 's'} reviewed
            </p>
            <p className="tiny muted mt-1">
              {percent(summary.goodOrEasy / Math.max(1, summary.reviewed))} rated Good or Easy
            </p>
            {summary.nextDue && (
              <p className="tiny muted mt-2">Next due: {new Date(summary.nextDue).toLocaleDateString()}</p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <button type="button" className="btn btn-primary w-full" onClick={shortQuiz}>
              <RotateCcw size={14} strokeWidth={1.5} />
              Short revision quiz
            </button>
            <button
              type="button"
              className="btn btn-ghost w-full"
              onClick={() => {
                setPhase('start')
                setIndex(0)
                setRatings({})
                setSummary(null)
                setError(null)
                setSelectedOption(null)
                setShowingAnswer(false)
                setSessionCards([])
              }}
            >
              Close review
            </button>
          </div>
        </div>
      )}

      {(phase === 'review' || phase === 'rating') && current && (
        <div className="flex flex-col gap-4">
          <div className="mb-2 flex items-center justify-between text-[11px] muted">
            <span>{cardProgress}</span>
            <span className="uppercase tracking-wide">
              {itemKind === 'flashcard' ? 'Flashcard' : 'Question'}
            </span>
          </div>

          <div className="glass-soft p-4 min-h-[220px] flex flex-col">
            {isFlashcard ? (
              <>
                <p className="text-sm leading-relaxed">{current.front ?? current.question}</p>
                {showingAnswer && (
                  <div className="mt-3 pt-3 border-t border-white/10">
                    <p className="text-xs leading-relaxed">{current.back}</p>
                    {current.sourcePage != null && (
                      <button
                        type="button"
                        className="source-chip mt-2"
                        onClick={() => void openPanel('learn', { topicId: current.topicId })}
                      >
                        <ChevronRight size={10} strokeWidth={1.5} />
                        {current.sourceLabel}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="text-sm leading-relaxed">{current.question}</p>
                {current.options && (
                  <div className="mt-3 flex flex-col gap-2">
                    {current.options.map((option, optionIndex) => {
                      const selected = selectedOption === optionIndex
                      return (
                        <button
                          key={optionIndex}
                          type="button"
                          onClick={() => selectOption(optionIndex)}
                          disabled={showingAnswer}
                          className={`flex items-start gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                            selected
                              ? 'border-amber/80 bg-amber/10'
                              : 'border-white/10 bg-white/5'
                          }`}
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
                {showingAnswer && current.correctIndex != null && (
                  <div className="mt-3 pt-3 border-t border-white/10">
                    <p className="text-xs leading-relaxed">
                      {currentCorrect() ? 'Correct.' : 'That option is not the best answer.'}
                    </p>
                    <p className="text-xs leading-relaxed muted mt-1">
                      {current.referenceAnswer}
                    </p>
                    {current.explanation && (
                      <p className="text-[11px] leading-relaxed muted mt-2">{current.explanation}</p>
                    )}
                    {current.sourcePage != null && (
                      <button
                        type="button"
                        className="source-chip mt-2"
                        onClick={() => void openPanel('learn', { topicId: current.topicId })}
                      >
                        <ChevronRight size={10} strokeWidth={1.5} />
                        {current.sourceLabel}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {!showingAnswer && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={showAnswer}
                disabled={busy}
              >
                <Loader2 size={13} strokeWidth={1.5} className={busy ? 'spin' : ''} />
                {busy ? null : 'Show answer'}
              </button>
              <span className="tiny muted">Space reveals the answer</span>
            </div>
          )}

          {showingAnswer && !busy && (
            <div className="flex flex-col gap-2">
              <p className="tiny uppercase tracking-wide muted">How well did you know it?</p>
              <div className="flex gap-2">
                {RATINGS.map(({ value, label }) => {
                  const days = intervalForRating(current!, value)
                  const alreadyRated = ratings[current!.id] === value
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => rate(value)}
                      disabled={alreadyRated}
                      className={`btn btn-sm flex flex-col items-center gap-1 ${
                        alreadyRated ? 'btn-primary opacity-100' : 'btn-ghost'
                      }`}
                    >
                      <span className="text-[10px]">{label}</span>
                      <span className="text-[10px] muted">{formatInterval(days)}</span>
                    </button>
                  )
                })}
              </div>
              <p className="tiny muted mt-1">1–4 · 1 Forgot · 2 Hard · 3 Good · 4 Easy</p>
            </div>
          )}

          {error && (
            <div className="glass-soft p-3">
              <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--weak)' }}>
                <AlertTriangle size={14} strokeWidth={1.5} className="mt-[1px] shrink-0" />
                {error}
              </p>
            </div>
          )}
        </div>
      )}

      {phase === 'review' && !current && (
        <div className="flex flex-col items-center gap-4 py-10 text-xs">
          <p className="muted">No cards right now.</p>
          <button type="button" className="btn btn-ghost" onClick={() => setPhase('start')}>
            Back
          </button>
        </div>
      )}
    </PanelShell>
  )
}
