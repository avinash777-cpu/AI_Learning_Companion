import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, Clock, Loader2, RefreshCw, RotateCcw, Sparkles } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import type { DueItem, ReviewRating } from '../../lib/types'
import { percent } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

type Phase = 'start' | 'review' | 'summary'

const RATINGS: { value: ReviewRating; label: string; key: string }[] = [
  { value: 'forgot', label: 'Forgot', key: '1' },
  { value: 'hard', label: 'Hard', key: '2' },
  { value: 'good', label: 'Good', key: '3' },
  { value: 'easy', label: 'Easy', key: '4' },
]

function formatInterval(days: number): string {
  const rounded = Math.max(1, Math.round(days))
  if (rounded === 1) return '1 day'
  if (rounded < 30) return `${rounded} days`
  return `${Math.round(rounded / 30)} month${Math.round(rounded / 30) > 1 ? 's' : ''}`
}

function renderRichText(text: string): React.ReactNode {
  const parts = text.split(/\*\*(.+?)\*\*/)
  return parts.map((part, index) => {
    if (index % 2 === 0) return part
    return <strong key={index}>{part}</strong>
  })
}

type SessionCard = DueItem & {
  intervalPreviews: Record<ReviewRating, number>
}

function toSessionCard(item: DueItem): SessionCard {
  return {
    ...item,
    intervalPreviews: item.intervalPreviews ?? { forgot: 1, hard: 1, good: 1, easy: 3 },
  }
}

export function ReviewPanel() {
  const { openPanel, closePanel, addToast, topics, reviewFilterTopicId } = useApp()

  const [phase, setPhase] = useState<Phase>('start')
  const [filterTopicId, setFilterTopicId] = useState<string | null>(reviewFilterTopicId ?? null)
  const [due, setDue] = useState<DueItem[]>([])
  const [newCards, setNewCards] = useState<DueItem[]>([])
  const [index, setIndex] = useState(0)
  const [showingAnswer, setShowingAnswer] = useState(false)
  const [selectedOption, setSelectedOption] = useState<number | null>(null)
  const [ratings, setRatings] = useState<Record<string, ReviewRating>>({})
  const [lastRatedItemId, setLastRatedItemId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<{
    reviewed: number
    goodOrEasy: number
    nextDue: string | null
    retry: SessionCard[]
  } | null>(null)
  const [sessionCardsState, setSessionCardsState] = useState<SessionCard[]>([])
  const loadRun = useRef(0)
  const cardRef = useRef<HTMLDivElement>(null)

  const current = sessionCardsState[index] ?? null
  const itemKind = current?.kind
  const isFlashcard = current?.kind === 'flashcard'

  const currentCorrect =
    current && itemKind === 'question' && selectedOption != null && current.correctIndex != null
      ? selectedOption === current.correctIndex
      : null

  const loadDue = useCallback(async () => {
    const id = ++loadRun.current
    setBusy(true)
    setError(null)
    try {
      const { due: items } = await api.getReviewsDue(100, filterTopicId)
      if (id === loadRun.current) setDue(items)
    } catch (err) {
      if (id === loadRun.current) setError((err as Error).message || 'Could not load due reviews.')
    } finally {
      if (id === loadRun.current) setBusy(false)
    }
  }, [filterTopicId])

  const loadNew = useCallback(async () => {
    const id = ++loadRun.current
    setBusy(true)
    setError(null)
    try {
      const { newCards: cards } = await api.getReviewsNew(100, filterTopicId)
      if (id === loadRun.current) setNewCards(cards ?? [])
    } catch (err) {
      if (id === loadRun.current) setError((err as Error).message || 'Could not load new cards.')
    } finally {
      if (id === loadRun.current) setBusy(false)
    }
  }, [filterTopicId])

  useEffect(() => {
    void loadDue()
    void loadNew()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterTopicId])

  useEffect(() => {
    if (current && cardRef.current) cardRef.current.focus()
  }, [current])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (phase !== 'review') return
      if (event.key === 'Escape') {
        closePanel()
        return
      }
      if (!showingAnswer) {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault()
          setShowingAnswer(true)
        }
        return
      }
      const digit = Number(event.key)
      if (digit >= 1 && digit <= 4) {
        event.preventDefault()
        void rate(RATINGS[digit - 1].value)
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [phase, showingAnswer, closePanel])

  const startSession = useCallback((cards: SessionCard[]) => {
    setSessionCardsState(cards)
    setIndex(0)
    setShowingAnswer(false)
    setSelectedOption(null)
    setRatings({})
    setLastRatedItemId(null)
    setSummary(null)
    setError(null)
    if (cards.length === 0) return
    setPhase('review')
  }, [])

  const startReview = async () => {
    setBusy(true)
    setError(null)
    try {
      const { due: items } = await api.getReviewsDue(100, filterTopicId)
      if (items.length === 0) {
        setError('No due cards right now.')
        return
      }
      startSession(items.map(toSessionCard))
    } catch (err) {
      setError((err as Error).message || 'Could not start the review.')
    } finally {
      setBusy(false)
    }
  }

  const studyNew = async () => {
    setBusy(true)
    setError(null)
    try {
      const { newCards: cards } = await api.getReviewsNew(100, filterTopicId)
      const ready = cards ?? []
      if (ready.length === 0) {
        setError('No new cards right now.')
        return
      }
      startSession(ready.map(toSessionCard))
    } catch (err) {
      setError((err as Error).message || 'Could not start studying new cards.')
    } finally {
      setBusy(false)
    }
  }

  const retryForgotten = () => {
    const retry = sessionCardsState.filter((card) => ratings[card.id] === 'forgot')
    if (retry.length === 0) return
    startSession(retry.map(toSessionCard))
  }

  const showAnswer = () => {
    setShowingAnswer(true)
    setSelectedOption(null)
  }

  const selectOption = (option: number) => {
    setSelectedOption(option)
  }

  const rate = async (rating: ReviewRating) => {
    if (!current) return
    setBusy(true)
    try {
      let answer: string | null = null
      if (itemKind === 'question' && current.options) {
        answer = selectedOption != null ? String(selectedOption) : ''
      }
      const result = await api.rateReviewItem(current.id, { rating, answer })
      setRatings((prev) => ({ ...prev, [current.id]: (result.item as { last_rating?: ReviewRating }).last_rating ?? rating }))
      setSelectedOption(null)
      setShowingAnswer(false)
      setLastRatedItemId(current.id)
      if (index >= sessionCardsState.length - 1) {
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

  const undoLastRating = async () => {
    if (!lastRatedItemId) return
    setBusy(true)
    try {
      const result = await api.undoReviewItem(lastRatedItemId)
      setRatings((prev) => {
        const next = { ...prev }
        delete next[lastRatedItemId!]
        return next
      })
      setLastRatedItemId(null)
      setShowingAnswer(false)
      setSessionCardsState((cards) =>
        cards.map((card) => (card.id === lastRatedItemId ? { ...card, ...result.item } : card)),
      )
    } catch (err) {
      setError((err as Error).message || 'Could not undo the last rating.')
    } finally {
      setBusy(false)
    }
  }

  const finishReview = async () => {
    let goodOrEasy = 0
    for (const item of sessionCardsState) {
      const r = ratings[item.id]
      if (r === 'good' || r === 'easy') goodOrEasy += 1
    }
    let nextDue: string | null = null
    try {
      const fetched = await api.getReviewsSummary()
      nextDue = fetched.nextDue
    } catch {
      // Ignore; summary still shows.
    }
    setSummary({
      reviewed: sessionCardsState.length,
      goodOrEasy,
      nextDue,
      retry: sessionCardsState.filter((card) => ratings[card.id] === 'forgot'),
    })
    setPhase('summary')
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

  const cardProgress = sessionCardsState.length > 0 ? `Card ${index + 1} of ${sessionCardsState.length}` : '0 of 0'
  const topicName = current?.topicName ?? ''
  const sourceLabel = current?.sourceLabel ?? ''
  const dueNow = due.filter((item) => new Date(item.dueAt).getTime() <= new Date().getTime()).length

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
          ) : (
            <>
              <div className="flex items-center gap-2 text-xs muted">
                <span className="font-medium">{dueNow}</span>
                <span>due now</span>
                <span className="mx-1">·</span>
                <span className="font-medium">{newCards.length}</span>
                <span>new cards</span>
                {due.length > 0 && (
                  <>
                    <span className="mx-1">·</span>
                    <span className="font-medium">
                      {new Date(due[0].dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                    <span>next due</span>
                  </>
                )}
              </div>
              <label className="flex items-center gap-1.5 text-xs mt-4">
                <span>Topic</span>
                <select
                  value={filterTopicId ?? 'all'}
                  className="field text-xs"
                  style={{ height: 'auto' }}
                  onChange={(event) =>
                    setFilterTopicId(event.target.value === 'all' ? null : event.target.value)
                  }
                >
                  <option value="all">All topics</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                </select>
              </label>
              {(due.length === 0 && newCards.length === 0) && (
                <div className="flex flex-col items-center gap-3 mt-4">
                  <p className="muted">No cards yet. Open a topic's notes to create flashcards.</p>
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-2 mt-4">
                {due.length > 0 && (
                  <button type="button" className="btn btn-primary flex-1" onClick={startReview}>
                    <Sparkles size={14} strokeWidth={1.5} />
                    <span>Start review</span>
                    <span className="text-[10px] muted block">({due.length} due)</span>
                  </button>
                )}
                {newCards.length > 0 && (
                  <button type="button" className="btn btn-ghost flex-1" onClick={studyNew}>
                    <Sparkles size={14} strokeWidth={1.5} />
                    <span>Study new cards now</span>
                    <span className="text-[10px] muted block">({newCards.length} new)</span>
                  </button>
                )}
              </div>
            </>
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
            {summary.retry.length > 0 && (
              <div className="mt-3">
                <p className="tiny uppercase tracking-wide muted">Cards to retry</p>
                <ul className="mt-1 text-xs muted">
                  {summary.retry.slice(0, 6).map((card) => (
                    <li key={card.id}>{card.topicName}</li>
                  ))}
                  {summary.retry.length > 6 && <li>…and {summary.retry.length - 6} more</li>}
                </ul>
                <button type="button" className="btn btn-primary mt-2 w-full" onClick={retryForgotten}>
                  Review these again
                </button>
              </div>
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
                setSessionCardsState([])
                setLastRatedItemId(null)
              }}
            >
              Close review
            </button>
          </div>
        </div>
      )}

      {phase === 'review' && current && (
        <div className="flex flex-col gap-4">
          <div className="mb-2 flex items-center justify-between text-[11px] muted">
            <span>{cardProgress}</span>
            <span className="flex items-center gap-1 uppercase tracking-wide">
              {itemKind === 'flashcard' ? 'Flashcard' : 'Question'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[10px] muted mb-2">
            {topicName && <span className="source-chip" title={topicName}>{topicName}</span>}
            {sourceLabel && <span className="source-chip">{sourceLabel}</span>}
          </div>

          <div className="glass-soft p-4 flex flex-col min-h-[240px]">
            {isFlashcard ? (
              <>
                <div ref={cardRef} tabIndex={0} className="card-text focus:outline-none">
                  <p className="text-base leading-relaxed">{current.front ?? current.question}</p>
                </div>
                {showingAnswer && (
                  <div className="mt-4 pt-3 border-t border-white/10 flex flex-col gap-2">
                    <p className="text-xs font-medium muted uppercase tracking-wide">Answer</p>
                    <p className="text-sm leading-relaxed">{renderRichText(current.back ?? '')}</p>
                    {current.sourcePage != null && (
                      <button
                        type="button"
                        className="source-chip mt-2"
                        onClick={() => void openPanel('learn', { topicId: current.topicId })}
                      >
                        <ChevronRight size={10} strokeWidth={1.5} />
                        Open notes for this topic
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="text-base leading-relaxed">{current.question}</p>
                {current.options && (
                  <div className="mt-4 flex flex-col gap-2">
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
                  <div className="mt-4 pt-3 border-t border-white/10 flex flex-col gap-2">
                    <p className="text-xs font-medium muted uppercase tracking-wide">
                      {currentCorrect ? 'Correct.' : 'That option is not the best answer.'}
                    </p>
                    <p className="text-xs leading-relaxed muted">{current.referenceAnswer}</p>
                    {current.explanation && (
                      <p className="text-[11px] leading-relaxed muted">{current.explanation}</p>
                    )}
                    {current.sourcePage != null && (
                      <button
                        type="button"
                        className="source-chip mt-2"
                        onClick={() => void openPanel('learn', { topicId: current.topicId })}
                      >
                        <ChevronRight size={10} strokeWidth={1.5} />
                        Open notes for this topic
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {!showingAnswer && (
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="btn btn-primary" onClick={showAnswer} disabled={busy}>
                <Loader2 size={13} strokeWidth={1.5} className={busy ? 'spin' : ''} />
                {busy ? null : 'Show answer'}
              </button>
              <span className="tiny muted">Space or Enter reveals the answer</span>
            </div>
          )}

          {showingAnswer && !busy && (
            <div className="flex flex-col gap-2">
              <p className="tiny uppercase tracking-wide muted">How well did you know it?</p>
              <div className="flex flex-wrap gap-2">
                {RATINGS.map(({ value, label, key }) => {
                  const days = current?.intervalPreviews?.[value] ?? 1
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
                      <span className="text-[10px]">{key} {label}</span>
                      <span className="text-[10px] muted">{formatInterval(days)}</span>
                    </button>
                  )
                })}
              </div>
              <p className="tiny muted mt-1">1–4 · 1 Forgot · 2 Hard · 3 Good · 4 Easy</p>
              <div className="flex items-center gap-2 mt-2">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setIndex((i) => i + 1)}>
                  Skip
                </button>
                {lastRatedItemId && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={undoLastRating}>
                    <RefreshCw size={12} strokeWidth={1.5} />
                    Undo last rating
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="mt-2 w-full">
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${((index + 1) / Math.max(1, sessionCardsState.length)) * 100}%` }} />
            </div>
            <p className="text-[10px] muted mt-1 text-right">{cardProgress}</p>
          </div>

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
