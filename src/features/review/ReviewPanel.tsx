import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CalendarDays,
  ChevronRight,
  Clock,
  Eye,
  Flame,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react'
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
  const dueThisWeek = useMemo(() => {
    const now = Date.now()
    const week = 7 * 24 * 60 * 60 * 1000
    return due.filter((item) => {
      const t = new Date(item.dueAt).getTime()
      return t > now && t <= now + week
    }).length
  }, [due])

  const startTopics = useMemo(() => {
    const map = new Map<string, { topicId: string; name: string; due: number; fresh: number }>()
    for (const item of due) {
      const entry = map.get(item.topicId) ?? { topicId: item.topicId, name: item.topicName || 'Topic', due: 0, fresh: 0 }
      entry.due += 1
      map.set(item.topicId, entry)
    }
    for (const item of newCards) {
      const entry = map.get(item.topicId) ?? { topicId: item.topicId, name: item.topicName || 'Topic', due: 0, fresh: 0 }
      entry.fresh += 1
      map.set(item.topicId, entry)
    }
    return [...map.values()].sort((a, b) => b.due + b.fresh - (a.due + a.fresh)).slice(0, 6)
  }, [due, newCards])
  const startTopicMax = Math.max(1, ...startTopics.map((t) => t.due + t.fresh))

  const sessionStreak = useMemo(() => {
    let streak = 0
    for (let i = 0; i < index; i += 1) {
      const rating = ratings[sessionCardsState[i]?.id]
      if (rating === 'good' || rating === 'easy') streak += 1
      else if (rating) streak = 0
    }
    return streak
  }, [index, ratings, sessionCardsState])
  const sessionProgress = sessionCardsState.length > 0 ? (index + 1) / sessionCardsState.length : 0

  return (
    <PanelShell title="Review" icon={Clock} side="left" center onClose={closePanel}>
      {phase === 'start' && (
        <div className="review-page flex flex-col gap-4">
          {busy ? (
            <div className="review-loading">
              <Loader2 size={18} strokeWidth={1.5} className="spin" style={{ color: 'var(--amber)' }} />
              <p className="muted">Loading your review queue…</p>
            </div>
          ) : error ? (
            <div className="review-loading">
              <p className="muted" style={{ color: 'var(--weak)' }}>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => void loadDue()}>
                <RefreshCw size={14} strokeWidth={1.5} />
                Retry
              </button>
            </div>
          ) : (
            <>
              <div className="review-hero">
                <p className="tiny uppercase tracking-wide muted">Today's session</p>
                <div className="review-hero-main">
                  <p className="review-hero-number">{dueNow}</p>
                  <div className="min-w-0">
                    <p className="review-hero-title">
                      {dueNow === 1 ? 'card due now' : 'cards due now'}
                    </p>
                    <p className="tiny muted">
                      {due.length} scheduled · {newCards.length} new to learn
                    </p>
                  </div>
                </div>
                <div className="review-stats">
                  <div className="review-stat">
                    <p className="review-stat-value">{dueNow}</p>
                    <p className="tiny muted">due now</p>
                  </div>
                  <div className="review-stat">
                    <p className="review-stat-value">{newCards.length}</p>
                    <p className="tiny muted">new cards</p>
                  </div>
                  <div className="review-stat">
                    <p className="review-stat-value">{dueThisWeek}</p>
                    <p className="tiny muted">due this week</p>
                  </div>
                </div>

                {startTopics.length > 0 && (
                  <div className="review-topics">
                    <p className="tiny uppercase tracking-wide muted">Topics in this session</p>
                    <div className="review-topic-chips">
                      {startTopics.map((topic) => (
                        <span key={topic.topicId} className="review-topic-chip" title={topic.name}>
                          {topic.name}
                          <b>{topic.due + topic.fresh}</b>
                        </span>
                      ))}
                    </div>
                    <div className="review-topic-bars">
                      {startTopics.map((topic) => (
                        <div key={topic.topicId} className="review-topic-row">
                          <span className="truncate">{topic.name}</span>
                          <div className="review-topic-track">
                            <span style={{ width: `${((topic.due + topic.fresh) / startTopicMax) * 100}%` }} />
                          </div>
                          <span className="muted">{topic.due + topic.fresh}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="review-hero-stats">
                  <div>
                    <Layers size={15} strokeWidth={1.5} className="muted" />
                    <span><strong>{newCards.length}</strong> new cards</span>
                  </div>
                  <div>
                    <CalendarDays size={15} strokeWidth={1.5} className="muted" />
                    <span>
                      <strong>
                        {due.length > 0
                          ? new Date(due[0].dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                          : '—'}
                      </strong>{' '}
                      next due
                    </span>
                  </div>
                </div>
              </div>

              <div className="review-filter">
                <label htmlFor="review-topic">Topic</label>
                <select
                  id="review-topic"
                  value={filterTopicId ?? 'all'}
                  className="field"
                  onChange={(event) =>
                    setFilterTopicId(event.target.value === 'all' ? null : event.target.value)
                  }
                >
                  <option value="all">All topics</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                </select>
              </div>

              {(due.length === 0 && newCards.length === 0) && (
                <div className="review-empty">
                  <Layers size={22} strokeWidth={1.5} className="muted" />
                  <p className="font-medium">Nothing queued yet</p>
                  <p className="tiny muted">Open a topic's notes to create flashcards and start a review session.</p>
                </div>
              )}

              <div className="review-cta">
                {due.length > 0 && (
                  <button type="button" className="btn btn-primary w-full" onClick={startReview}>
                    <Sparkles size={15} strokeWidth={1.5} />
                    <span>Start review</span>
                    <span className="review-cta-count">{due.length}</span>
                  </button>
                )}
                {newCards.length > 0 && (
                  <button type="button" className="btn btn-ghost w-full" onClick={studyNew}>
                    <Eye size={15} strokeWidth={1.5} />
                    <span>Study new cards</span>
                    <span className="review-cta-count">{newCards.length}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {phase === 'summary' && summary && (
        <div className="review-page flex flex-col gap-4">
          <div className="review-summary">
            <div className="review-summary-top">
              <div
                className="review-ring"
                style={{
                  background: `conic-gradient(var(--amber) ${Math.round(
                    (summary.goodOrEasy / Math.max(1, summary.reviewed)) * 360,
                  )}deg, rgba(255,255,255,.1) 0)`,
                }}
              >
                <div className="review-ring-inner">
                  <strong>{percent(summary.goodOrEasy / Math.max(1, summary.reviewed))}</strong>
                  <span>recall</span>
                </div>
              </div>
              <div className="min-w-0">
                <p className="tiny uppercase tracking-wide muted">Session complete</p>
                <p className="review-summary-title">
                  {summary.reviewed} card{summary.reviewed === 1 ? '' : 's'} reviewed
                </p>
                <p className="tiny muted">
                  {summary.goodOrEasy} rated Good or Easy
                  {summary.nextDue
                    ? ` · next due ${new Date(summary.nextDue).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
                    : ''}
                </p>
              </div>
            </div>

            {summary.retry.length > 0 && (
              <div className="review-retry">
                <p className="tiny uppercase tracking-wide muted">Cards to revisit</p>
                <div className="review-retry-list">
                  {summary.retry.slice(0, 6).map((card) => (
                    <span key={card.id} className="review-retry-chip">{card.topicName}</span>
                  ))}
                  {summary.retry.length > 6 && (
                    <span className="review-retry-chip">+{summary.retry.length - 6} more</span>
                  )}
                </div>
                <button type="button" className="btn btn-primary mt-3 w-full" onClick={retryForgotten}>
                  Review these again
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <button type="button" className="btn btn-primary w-full" onClick={shortQuiz}>
              <RotateCcw size={15} strokeWidth={1.5} />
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
        <div className="review-page review-session flex flex-col gap-3">
          <div className="review-progress-head">
            <div className="review-progress-left">
              <div
                className="review-progress-ring"
                style={{
                  background: `conic-gradient(var(--amber) ${Math.round(sessionProgress * 360)}deg, rgba(255,255,255,.12) 0)`,
                }}
                role="img"
                aria-label={`${Math.round(sessionProgress * 100)} percent complete`}
              >
                <span>
                  {index + 1}<i>/{sessionCardsState.length}</i>
                </span>
              </div>
              <span>{cardProgress}</span>
            </div>
            <div className="review-progress-right">
              {sessionStreak > 0 && (
                <span className="review-streak" title="Consecutive Good or Easy ratings">
                  <Flame size={14} strokeWidth={1.5} />
                  {sessionStreak}
                </span>
              )}
              <span className="review-kind">
                {itemKind === 'flashcard' ? 'Flashcard' : 'Question'}
              </span>
            </div>
          </div>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${((index + 1) / Math.max(1, sessionCardsState.length)) * 100}%` }}
            />
          </div>

          <div className="review-tags">
            {topicName && <span className="source-chip" title={topicName}>{topicName}</span>}
            {sourceLabel && sourceLabel !== topicName && (
              <span className="source-chip">{sourceLabel}</span>
            )}
          </div>

          <div className="review-stack">
            <span className="review-stack-layer review-stack-layer-2" aria-hidden="true" />
            <span className="review-stack-layer review-stack-layer-1" aria-hidden="true" />
            <div
              ref={cardRef}
              tabIndex={-1}
              className={`review-flip ${isFlashcard ? 'review-flip-flash' : ''}`}
              data-flipped={showingAnswer}
            >
            <div className="review-flip-inner">
              <div
                className={`review-face review-front ${isFlashcard ? 'is-clickable' : ''}`}
                role={isFlashcard && !showingAnswer ? 'button' : undefined}
                tabIndex={isFlashcard && !showingAnswer ? 0 : -1}
                aria-hidden={showingAnswer}
                aria-label={isFlashcard ? 'Flashcard prompt. Activate to reveal the answer.' : undefined}
                onClick={isFlashcard ? showAnswer : undefined}
                onKeyDown={
                  isFlashcard
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          showAnswer()
                        }
                      }
                    : undefined
                }
              >
                <p className="review-kicker">{isFlashcard ? 'Prompt' : 'Question'}</p>
                <p className="review-question">{current.front ?? current.question}</p>

                {isFlashcard ? (
                  <span className="review-hint">
                    <Eye size={15} strokeWidth={1.5} />
                    Tap the card to reveal the answer
                  </span>
                ) : (
                  current.options && (
                    <div className="review-options">
                      {current.options.map((option, optionIndex) => {
                        const selected = selectedOption === optionIndex
                        const isCorrectOption = current.correctIndex === optionIndex
                        return (
                          <button
                            key={optionIndex}
                            type="button"
                            onClick={() => selectOption(optionIndex)}
                            disabled={showingAnswer}
                            aria-pressed={selected}
                            className={`review-option ${selected ? 'is-selected' : ''} ${
                              showingAnswer && isCorrectOption ? 'is-correct' : ''
                            } ${
                              showingAnswer && selected && !currentCorrect ? 'is-wrong' : ''
                            }`}
                          >
                            <span className="review-option-key">{optionIndex + 1}</span>
                            <span>{option}</span>
                          </button>
                        )
                      })}
                    </div>
                  )
                )}
              </div>

              <div className="review-face review-back" aria-hidden={!showingAnswer}>
                <p className="review-kicker">{isFlashcard ? 'Answer' : 'Answer & explanation'}</p>
                {isFlashcard ? (
                  <div className="review-answer">
                    {renderRichText(current.back ?? 'No answer saved yet.')}
                  </div>
                ) : (
                  <div className="review-answer-wrap">
                    <p
                      className={`review-result ${
                        currentCorrect === true ? 'is-correct' : currentCorrect === false ? 'is-wrong' : ''
                      }`}
                    >
                      {currentCorrect === true
                        ? 'Correct'
                        : currentCorrect === false
                          ? 'Not quite'
                          : 'Reference answer'}
                    </p>
                    {current.options && selectedOption != null && (
                      <p className="tiny muted">
                        Your answer: {selectedOption + 1}. {current.options[selectedOption]}
                      </p>
                    )}
                    {current.options && current.correctIndex != null && (
                      <p className="tiny muted">
                        Best answer: {current.correctIndex + 1}. {current.options[current.correctIndex]}
                      </p>
                    )}
                    <p className="review-answer">{current.referenceAnswer}</p>
                    {current.explanation && (
                      <p className="tiny muted review-explanation">{current.explanation}</p>
                    )}
                  </div>
                )}

                {current.sourcePage != null && (
                  <button
                    type="button"
                    className="source-chip review-source"
                    onClick={() => void openPanel('learn', { topicId: current.topicId })}
                  >
                    <ChevronRight size={14} strokeWidth={1.5} />
                    Open notes · page {current.sourcePage}
                  </button>
                )}
              </div>
            </div>
          </div>
          </div>

          {!showingAnswer && (
            <div className="review-reveal-wrap">
              <button type="button" className="btn btn-primary w-full" onClick={showAnswer} disabled={busy}>
                <Eye size={15} strokeWidth={1.5} />
                Show answer
              </button>
              <p className="tiny muted review-keyhint">Space or Enter reveals the answer</p>
            </div>
          )}

          {showingAnswer && !busy && (
            <div className="review-rate">
              <p className="tiny uppercase tracking-wide muted">How well did you know it?</p>
              <div className="rating-grid">
                {RATINGS.map(({ value, label, key }) => {
                  const days = current.intervalPreviews?.[value] ?? 1
                  const alreadyRated = ratings[current.id] === value
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => rate(value)}
                      disabled={alreadyRated}
                      data-tone={value}
                      className={`rating-btn ${alreadyRated ? 'is-active' : ''}`}
                    >
                      <span className="rating-label">
                        <span className="rating-key">{key}</span>
                        {label}
                      </span>
                      <span className="rating-interval">{formatInterval(days)}</span>
                    </button>
                  )
                })}
              </div>
              <p className="tiny muted review-keyhint">
                Press 1–4 · Forgot · Hard · Good · Easy
              </p>
              <div className="review-tools">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setIndex((i) => i + 1)}>
                  Skip
                </button>
                {lastRatedItemId && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={undoLastRating}>
                    <RefreshCw size={14} strokeWidth={1.5} />
                    Undo last rating
                  </button>
                )}
              </div>
            </div>
          )}

          {showingAnswer && busy && (
            <p className="tiny muted review-keyhint flex items-center justify-center gap-2">
              <Loader2 size={14} strokeWidth={1.5} className="spin" />
              Saving your rating…
            </p>
          )}

          {error && (
            <div className="glass-soft p-3">
              <p className="flex items-start gap-2 text-sm" style={{ color: 'var(--weak)' }}>
                <AlertTriangle size={15} strokeWidth={1.5} className="mt-[1px] shrink-0" />
                {error}
              </p>
            </div>
          )}
        </div>
      )}

      {phase === 'review' && !current && (
        <div className="review-page review-loading">
          <p className="muted">No cards right now.</p>
          <button type="button" className="btn btn-ghost" onClick={() => setPhase('start')}>
            Back
          </button>
        </div>
      )}
    </PanelShell>
  )
}
