import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clock,
  Loader2,
  Star,
  X,
  Check,
} from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { openDocumentPage } from '../../lib/document'
import { percent } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

type Phase = 'setup' | 'confirm' | 'exam' | 'report'

const COUNTS = [10, 20, 30, 40]
const DURATIONS = [15, 30, 45, 60, 90, 120, 180]
const DIFFICULTIES: { value: 'easy' | 'mixed' | 'hard'; label: string }[] = [
  { value: 'easy', label: 'Easy' },
  { value: 'mixed', label: 'Mixed' },
  { value: 'hard', label: 'Hard' },
]

function remainingMs(deadlineAt: string): number {
  return Math.max(0, new Date(deadlineAt).getTime() - Date.now())
}

function formatTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function ExamPanel() {
  const {
    activeDocId,
    activeDocument,
    documents,
    topics,
    topicStats,
    openPanel,
    closePanel,
    addToast,
    userId,
  } = useApp()

  const [phase, setPhase] = useState<Phase>('setup')
  const [plan, setPlan] = useState<{
    title: string
    examDate: string | null
    prepHoursPerWeek: number | null
    documentIds: string[]
    topicIds: string[]
    questionCount: number
    durationMinutes: number
    difficulty: 'easy' | 'mixed' | 'hard'
  }>({
    title: '',
    examDate: null,
    prepHoursPerWeek: null,
    documentIds: [],
    topicIds: [],
    questionCount: 20,
    durationMinutes: 45,
    difficulty: 'mixed',
  })
  const [timeline, setTimeline] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [questions, setQuestions] = useState<any[]>([])
  const [attemptId, setAttemptId] = useState<string | null>(null)
  const [deadlineAt, setDeadlineAt] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [timeLeftMs, setTimeLeftMs] = useState(0)
  const [flagged, setFlagged] = useState<Set<string>>(new Set())
  const [currentIndex, setCurrentIndex] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [report, setReport] = useState<any>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const autosaveRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const current = questions[currentIndex] ?? null
  const answeredCount = Object.keys(answers).filter((q) => answers[q]?.trim().length > 0).length
  const unansweredCount = questions.length - answeredCount

  const loadPlan = useCallback(async () => {
    if (!userId) return
    try {
      const { plans } = await api.listExams()
      if (plans.length > 0) setPlan((p) => ({ ...p, documentIds: plans[0].document_ids, topicIds: plans[0].topic_ids }))
    } catch {
      // Ignore; setup defaults are fine.
    }
  }, [userId, api])

  useEffect(() => {
    void loadPlan()
  }, [loadPlan])

  // Resume an in-progress attempt from localStorage on reload.
  useEffect(() => {
    const saved = localStorage.getItem('exam-attempt')
    if (saved) {
      try {
        const { attemptId: aid, deadlineAt: da } = JSON.parse(saved)
        if (aid && da && remainingMs(da) > 0) {
          setAttemptId(aid)
          setDeadlineAt(da)
          setPhase('exam')
          void fetchAttempt(aid)
        } else {
          localStorage.removeItem('exam-attempt')
        }
      } catch {
        localStorage.removeItem('exam-attempt')
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchAttempt = async (aid: string) => {
    try {
      const { attempt, questions: qs } = await api.getExamAttempt(aid)
      setQuestions(qs)
      setAttemptId(aid)
      setDeadlineAt(attempt.deadlineAt ?? '')
      setPhase('exam')
      // Restore saved answers.
      const savedAnswers: Record<string, string> = {}
      for (const a of attempt.answers ?? []) {
        if (a.answer) savedAnswers[a.questionRef] = a.answer
      }
      setAnswers(savedAnswers)
      startTimer(attempt.deadlineAt ?? '')
    } catch (err) {
      setError((err as Error).message || 'Could not resume exam.')
    }
  }

  const startTimer = (deadline: string | null = deadlineAt) => {
    if (timerRef.current) clearInterval(timerRef.current)
    if (!deadline) return
    setTimeLeftMs(remainingMs(deadline))
    timerRef.current = setInterval(() => {
      const ms = remainingMs(deadline)
      setTimeLeftMs(ms)
      if (ms <= 0) {
        clearInterval(timerRef.current!)
        timerRef.current = null
        void autoSubmit()
      }
    }, 1000)
  }

  const autoSubmit = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      const result = await api.submitExam(attemptId!)
      setReport(result.report)
      localStorage.removeItem('exam-attempt')
      setPhase('report')
      setSubmitting(false)
    } catch (err) {
      setSubmitError((err as Error).message || 'Auto-submit failed.')
      setSubmitting(false)
    }
  }

  // We need the created plan id. Store it.
  const [createdPlanId, setCreatedPlanId] = useState<string | null>(null)

  const handleCreatePlan = async () => {
    if (!plan.title.trim()) {
      setError('Give your exam a title.')
      return
    }
    if (plan.documentIds.length === 0 || plan.topicIds.length === 0) {
      setError('Select at least one document and one topic.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const { plan: p, timeline: tl } = await api.createExamPlan({
        title: plan.title,
        examDate: plan.examDate,
        prepHoursPerWeek: plan.prepHoursPerWeek,
        documentIds: plan.documentIds,
        topicIds: plan.topicIds,
        questionCount: plan.questionCount as 10 | 20 | 30 | 40,
        durationMinutes: plan.durationMinutes,
        difficulty: plan.difficulty,
      })
      if (!p?.id) {
        throw new Error('The plan was created without an id. Please try again.')
      }
      // Keep the client-shaped plan (camelCase) intact; the API row uses snake_case
      // fields and replacing the whole object would break the render on create.
      setPlan((prev) => ({
        ...prev,
        title: p.title ?? prev.title,
        examDate: p.exam_date ?? prev.examDate,
        prepHoursPerWeek: p.prep_hours_per_week ?? prev.prepHoursPerWeek,
        documentIds: Array.isArray(p.document_ids) ? p.document_ids : prev.documentIds,
        topicIds: Array.isArray(p.topic_ids) ? p.topic_ids : prev.topicIds,
        questionCount: p.question_count ?? prev.questionCount,
        durationMinutes: p.duration_minutes ?? prev.durationMinutes,
      }))
      setTimeline(tl ?? null)
      setCreatedPlanId(p.id)
      setPhase('confirm')
    } catch (err) {
      setError((err as Error).message || 'Could not create exam plan.')
    } finally {
      setBusy(false)
    }
  }

  const handleStart = async () => {
    if (!createdPlanId) {
      setError('Plan not created.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const { attemptId: aid, deadlineAt: da, questions: qs } = await api.startExam(createdPlanId)
      if (!aid || !da) throw new Error('The exam did not start. Please try again.')
      setAttemptId(aid)
      setDeadlineAt(da)
      setQuestions(Array.isArray(qs) ? qs : [])
      localStorage.setItem('exam-attempt', JSON.stringify({ attemptId: aid, deadlineAt: da }))
      setPhase('exam')
      startTimer(da)
    } catch (err) {
      setError((err as Error).message || 'Could not start exam.')
    } finally {
      setBusy(false)
    }
  }

  const setAnswer = (ref: string, answer: string) => {
    setAnswers((prev) => ({ ...prev, [ref]: answer }))
    if (autosaveRef.current) clearTimeout(autosaveRef.current)
    autosaveRef.current = setTimeout(() => {
      void api.saveExamAnswer(attemptId!, { questionRef: ref, answer }).catch(() => {
        // Autosave is best-effort; never block the exam.
      })
    }, 800)
  }

  const toggleFlag = (ref: string) => {
    setFlagged((prev) => {
      const next = new Set(prev)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
  }

  const goTo = (index: number) => {
    if (index >= 0 && index < questions.length) setCurrentIndex(index)
  }

  const nextQuestion = () => {
    if (currentIndex < questions.length - 1) setCurrentIndex(currentIndex + 1)
    else void handleSubmit()
  }

  const prevQuestion = () => {
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1)
  }

  const handleSubmit = async () => {
    const flaggedCount = flagged.size
    if (!window.confirm(`Submit exam? ${unansweredCount} unanswered, ${flaggedCount} flagged for review.`)) return
    setSubmitting(true)
    setError(null)
    try {
      // Flush pending autosaves.
      if (autosaveRef.current) clearTimeout(autosaveRef.current)
      for (const [ref, answer] of Object.entries(answers)) {
        await api.saveExamAnswer(attemptId!, { questionRef: ref, answer }).catch(() => {})
      }
      const result = await api.submitExam(attemptId!)
      setReport(result.report)
      localStorage.removeItem('exam-attempt')
      setPhase('report')
    } catch (err) {
      setSubmitError((err as Error).message || 'Submit failed.')
    } finally {
      setSubmitting(false)
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    }
  }

  const handleRetakeWeak = () => {
    const weak = report?.weakSections ?? []
    if (weak.length === 0) {
      addToast('info', 'No weak sections to retake.')
      return
    }
    const topicIds = weak.map((w: { topicId: string }) => w.topicId)
    setPlan({
      title: `Retake: ${plan.title}`,
      examDate: plan.examDate,
      prepHoursPerWeek: plan.prepHoursPerWeek,
      documentIds: plan.documentIds,
      topicIds,
      questionCount: Math.min(20, weak.length * 3) || 10,
      durationMinutes: plan.durationMinutes,
      difficulty: 'mixed',
    })
    setCreatedPlanId(null)
    setPhase('setup')
  }

  const handleBackToPlan = () => {
    setPhase('confirm')
  }

  // ---- Render setup ----
  const docOptions = useMemo(() => {
    return documents.map((doc) => ({
      id: doc.id,
      name: doc.name,
      topics: topics.filter((t) => t.document_id === doc.id),
    }))
  }, [documents, topics])

  const selectedTopicSet = useMemo(() => new Set(plan.topicIds), [plan.topicIds])
  const selectedDocSet = useMemo(() => new Set(plan.documentIds), [plan.documentIds])

  const readyToStart = plan.title.trim().length > 0 && plan.documentIds.length > 0 && plan.topicIds.length > 0

  return (
    <PanelShell title="Exam Simulator" icon={Clock} side="right" center onClose={closePanel}>
      {phase === 'setup' && (
        <div className="flex flex-col gap-4">
          <div className="glass-soft p-3">
            <p className="tiny uppercase tracking-wide muted">Create a timed mock exam</p>
            <div className="mt-2 flex flex-col gap-2">
              <label className="label">Title</label>
              <input
                className="field"
                value={plan.title}
                onChange={(e) => {
                  setPlan((p) => ({ ...p, title: e.target.value }))
                }}
                placeholder="e.g. Ch1 Mock Exam"
              />
            </div>
            <div className="mt-2 flex flex-col gap-2">
              <label className="label">Exam date (optional)</label>
              <input
                className="field"
                type="date"
                value={plan.examDate ?? ''}
                onChange={(e) => {
                  setPlan((p) => ({ ...p, examDate: e.target.value || null }))
                }}
              />
              <label className="label mt-1">Prep hours per week (optional)</label>
              <input
                className="field"
                type="number"
                min="0"
                max="168"
                value={plan.prepHoursPerWeek ?? ''}
                onChange={(e) => {
                  setPlan((p) => ({ ...p, prepHoursPerWeek: e.target.value === '' ? null : Number(e.target.value) }))
                }}
              />
            </div>
            <div className="mt-2 flex flex-col gap-2">
              <label className="label">Questions</label>
              <div className="flex flex-wrap gap-1.5">
                {COUNTS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`btn btn-sm ${plan.questionCount === value ? 'btn-primary' : ''}`}
                    onClick={() => setPlan((p) => ({ ...p, questionCount: value }))}
                    aria-pressed={plan.questionCount === value}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <label className="label mt-2 block">Duration (minutes)</label>
              <div className="flex flex-wrap gap-1.5">
                {DURATIONS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`btn btn-sm ${plan.durationMinutes === value ? 'btn-primary' : ''}`}
                    onClick={() => setPlan((p) => ({ ...p, durationMinutes: value }))}
                    aria-pressed={plan.durationMinutes === value}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <label className="label mt-2 block">Difficulty</label>
              <div className="flex flex-wrap gap-1.5">
                {DIFFICULTIES.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    className={`btn btn-sm capitalize ${plan.difficulty === d.value ? 'btn-primary' : ''}`}
                    onClick={() => setPlan((p) => ({ ...p, difficulty: d.value }))}
                    aria-pressed={plan.difficulty === d.value}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="glass-soft p-3">
            <p className="tiny uppercase tracking-wide muted">Syllabus</p>
            <div className="mt-2 space-y-2">
              {docOptions.map((doc: { id: string; name: string; topics: any[] }) => {
                const docChecked = selectedDocSet.has(doc.id)
                return (
                  <div key={doc.id} className="border border-white/10 rounded-lg p-2">
                    <div className="flex items-center gap-2 mb-1">
                      <input
                        type="checkbox"
                        checked={docChecked}
                        onChange={(e) => {
                          const next = new Set(plan.documentIds)
                          if (e.target.checked) next.add(doc.id)
                          else next.delete(doc.id)
                          setPlan((p) => ({ ...p, documentIds: Array.from(next) }))
                        }}
                      />
                      <span className="text-xs font-medium">{doc.name}</span>
                    </div>
                    <div className="ml-3 space-y-1">
                      {doc.topics.map((topic: { id: string; name: string; document_id: string; summary: string | null }) => {
                        const topicChecked = selectedTopicSet.has(topic.id)
                        const stat = topicStats.find((s) => s.topic_id === topic.id)
                        return (
                          <label key={topic.id} className="flex items-center gap-2 text-xs cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={topicChecked}
                              onChange={(e) => {
                                const next = new Set(plan.topicIds)
                                if (e.target.checked) next.add(topic.id)
                                else next.delete(topic.id)
                                setPlan((p) => ({ ...p, topicIds: Array.from(next) }))
                              }}
                            />
                            <span>{topic.name}</span>
                            {stat && (
                              <span className="ml-auto text-[10px] muted">{percent(stat.accuracy)}</span>
                            )}
                          </label>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
              {docOptions.length === 0 && <p className="text-xs muted">No documents yet. Upload one first.</p>}
            </div>
          </div>

          {timeline && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">Study timeline</p>
              <div className="mt-2 flex flex-col gap-1 text-xs">
                <span>
                  Days left: <span className="font-medium">{timeline.daysLeft ?? 0}</span>&nbsp;·&nbsp;
                  Hours available: <span className="font-medium">{timeline.hoursAvailable ?? 0}</span>&nbsp;·&nbsp;
                  {timeline.enoughTime ? 'Enough time' : <span style={{ color: 'var(--weak)' }}>Not enough time</span>}
                </span>
                <span>Est. hours needed: <span className="font-medium">{timeline.hoursNeeded ?? 0}</span></span>
              </div>
              {Array.isArray(timeline.perTopic) && timeline.perTopic.length > 0 && (
                <div className="mt-2">
                  <p className="tiny uppercase tracking-wide muted">Per-topic revision split</p>
                  <div className="mt-1 flex flex-col gap-1">
                    {timeline.perTopic.map((t: any) => (
                      <div key={t.topicId} className="flex items-center gap-2 text-xs">
                        <span className="flex-1 truncate">{t.topicName}</span>
                        <span className="w-16">
                          <div className="bg-white/10 rounded-full h-2">
                            <div
                              className="bg-amber rounded-full h-2"
                              style={{ width: `${Math.min(100, Math.round((t.hours / Math.max(1, timeline.hoursAvailable ?? 1)) * 100))}%` }}
                            />
                          </div>
                        </span>
                        <span className="w-12 text-right">{t.hours}h</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {!timeline.enoughTime && (
                <p className="mt-2 text-xs" style={{ color: 'var(--weak)' }}>
                  Not enough time at your selected prep hours — consider more hours per week or an earlier exam date.
                </p>
              )}
              {(timeline.dueReviewItems ?? 0) > 0 && (
                <p className="mt-1 text-xs muted">{timeline.dueReviewItems} review item{timeline.dueReviewItems === 1 ? '' : 's'} due in the syllabus.</p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="btn btn-primary w-full"
              disabled={busy || !readyToStart}
              onClick={handleCreatePlan}
            >
              {busy ? <Loader2 size={15} strokeWidth={1.5} className="spin" /> : 'Create plan'}
            </button>
            {error && <p className="text-[10px]" style={{ color: 'var(--weak)' }}>{error}</p>}
          </div>
          {!activeDocId && <p className="text-xs muted">Upload a document first.</p>}
        </div>
      )}

      {phase === 'confirm' && (
        <div className="flex flex-col items-center gap-4 py-10 text-xs">
          <p className="text-xs font-medium">Timed exam: {plan.questionCount} questions · {plan.durationMinutes} min</p>
          <p className="text-[10px] muted">Answers autosave. Submitting ends the exam.</p>
          {plan.examDate && (
            <p className="text-[10px] muted">Exam date: {new Date(plan.examDate).toLocaleDateString()}</p>
          )}
          <div className="flex flex-col gap-2 w-full">
            <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={handleStart}>
              {busy ? <Loader2 size={15} strokeWidth={1.5} className="spin" /> : 'Start exam'}
            </button>
            <button type="button" className="btn btn-ghost w-full" onClick={() => setPhase('setup')}>
              Back
            </button>
          </div>
          {error && <p className="text-[10px]" style={{ color: 'var(--weak)' }}>{error}</p>}
        </div>
      )}

      {phase === 'exam' && (
        <div className="flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock size={14} strokeWidth={1.5} className="muted" />
              <span className="text-xs font-mono font-medium">
                {timeLeftMs > 0 ? formatTime(timeLeftMs) : '0:00'}
              </span>
            </div>
            <span className="text-[10px] muted">Question {currentIndex + 1} of {questions.length}</span>
          </div>

          <div className="flex flex-col gap-2">
            <div className="exam-nav flex flex-wrap gap-1.5" role="navigation" aria-label="Question navigator">
              {questions.map((q, i) => {
                const answered = answers[q.id]?.trim().length > 0
                const isFlagged = flagged.has(q.id)
                const isCurrent = i === currentIndex
                return (
                  <button
                    key={q.id}
                    type="button"
                    aria-label={`Question ${i + 1}${answered ? ', answered' : ''}${isFlagged ? ', flagged' : ''}`}
                    onClick={() => goTo(i)}
                    className={`h-10 w-10 shrink-0 rounded-full text-xs border transition-colors ${
                      isCurrent
                        ? 'border-amber bg-amber/20'
                        : answered
                          ? isFlagged
                            ? 'border-amber bg-amber/30'
                            : 'border-white/20 bg-white/10'
                          : isFlagged
                            ? 'border-white/40 bg-white/5'
                            : 'border-white/10 bg-white/5'
                    }`}
                  >
                    {i + 1}
                  </button>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => toggleFlag(current?.id ?? '')}
                title="Flag for review"
              >
                <Star size={14} strokeWidth={1.5} className={flagged.has(current?.id ?? '') ? 'fill-amber' : ''} />
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={prevQuestion}
                disabled={currentIndex === 0}
              >
                <ArrowRight size={13} strokeWidth={1.5} className="-rotate-180" />
                Prev
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={nextQuestion}
                disabled={submitting || timeLeftMs <= 0 || !current?.id}
              >
                {currentIndex === questions.length - 1 ? 'Finish exam' : 'Next'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={handleSubmit}
                disabled={submitting}
              >
                Submit exam
              </button>
            </div>
          </div>

          {timeLeftMs <= 0 && (
            <div className="glass-soft p-2" style={{ color: 'var(--weak)' }}>
              <p className="text-xs">Time is up. Your answers will be auto-submitted.</p>
            </div>
          )}

          {submitError && <p className="text-[10px]" style={{ color: 'var(--weak)' }}>{submitError}</p>}

          <div className="flex-1 overflow-y-auto">
            {!current ? (
              <p className="text-xs muted">Loading question…</p>
            ) : (
              <div className="glass-soft p-4">
                <p className="text-sm leading-relaxed">{current.question}</p>
                {current.type === 'mcq' && current.options && (
                  <div className="mt-4 flex flex-col gap-2">
                    {current.options.map((option: string, optionIndex: number) => {
                      const selected = answers[current.id] === String(optionIndex)
                      return (
                        <button
                          key={optionIndex}
                          type="button"
                          onClick={() => setAnswer(current!.id, String(optionIndex))}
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
                {current.type === 'short' && (
                  <textarea
                    className="field resize-none mt-2"
                    style={{ height: 120, paddingTop: 12 }}
                    placeholder="Type your answer…"
                    value={answers[current.id] ?? ''}
                    onChange={(e) => setAnswer(current.id, e.target.value)}
                    aria-label="Your answer"
                  />
                )}
                <p className="mt-2 tiny muted">Keys 1–4 select an option · Enter continues</p>
              </div>
            )}
          </div>
        </div>
      )}

      {phase === 'report' && report && (
        <div className="flex flex-col gap-4">
          <div className="glass-soft p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="tiny uppercase tracking-wide muted">Score</p>
                <p className="mt-1 text-4xl font-medium" style={{ fontFamily: 'var(--font-heading)' }}>
                  {percent(report.percentage ?? 0)}
                </p>
                <p className="tiny muted mt-1">
                  {report.total} of {report.maxScore} &nbsp;·&nbsp; {formatTime(report.timeUsedSeconds)} of{' '}
                  {formatTime(report.timeAllowedSeconds)}
                </p>
              </div>
              <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{
                background: (report.percentage ?? 0) >= 0.75 ? 'rgba(127,214,176,.2)' : (report.percentage ?? 0) >= 0.5 ? 'rgba(246,181,109,.2)' : 'rgba(239,123,123,.2)',
                color: (report.percentage ?? 0) >= 0.75 ? 'var(--strong)' : (report.percentage ?? 0) >= 0.5 ? 'var(--amber)' : 'var(--weak)',
              }}>
                {(report.percentage ?? 0) >= 0.75 ? (
                  <Check size={16} strokeWidth={2} />
                ) : (report.percentage ?? 0) >= 0.5 ? (
                  <AlertTriangle size={16} strokeWidth={1.5} />
                ) : (
                  <X size={16} strokeWidth={2} />
                )}
              </span>
            </div>
            {report.suggestedHours != null && (
              <p className="mt-2 text-xs muted">
                Suggested revision: {report.suggestedHours} hour{report.suggestedHours === 1 ? '' : 's'}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3">
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">By topic</p>
              <div className="mt-2 flex flex-col gap-1.5">
                {(report.perTopic ?? []).map((t: any) => (
                  <div key={t.topicId} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs">{t.topicName}</span>
                    <span className="text-[10px] muted">{Math.round(t.percentage * 100)}%</span>
                    <div className="w-20 shrink-0">
                      <div className="bg-white/10 rounded-full h-2">
                        <div
                          className="bg-amber rounded-full h-2"
                          style={{ width: `${Math.round(t.percentage * 100)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">By difficulty</p>
              <div className="mt-2 flex flex-col gap-1.5">
                {(report.perDifficulty ?? []).map((d: any) => (
                  <div key={d.level} className="flex items-center gap-2 text-[10px]">
                    <span>Level {d.level}</span>
                    <span className="text-[10px] muted">{Math.round(d.accuracy * 100)}%</span>
                    <span className="text-[10px] muted">({d.total})</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {(report.weakSections?.length ?? 0) > 0 && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">Weak sections (below 50%)</p>
              <ul className="mt-2 flex flex-col gap-1 text-[10px]">
                {(report.weakSections ?? []).map((w: any) => (
                  <li key={w.topicId} className="flex justify-between">
                    <span>{w.topicName}</span>
                    <span style={{ color: 'var(--weak)' }}>{Math.round(w.percentage * 100)}%</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(report.reviseList?.length ?? 0) > 0 && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">Revise before your exam</p>
              <ul className="mt-2 flex flex-col gap-1.5">
                {(report.reviseList ?? []).map((r: any) => (
                  <li key={r.topicId} className="flex items-center gap-2 text-[10px]">
                    <span className="flex-1 truncate">{r.topicName}</span>
                    <span className="text-[10px] muted">{Math.round(r.percentage * 100)}%</span>
                    {r.suggestedHours != null && (
                      <span className="text-[10px] muted">{r.suggestedHours}h</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="glass-soft p-3">
            <p className="tiny uppercase tracking-wide muted">Question review</p>
            <div className="mt-2 flex flex-col gap-2 max-h-[40vh] overflow-y-auto pr-2">
              {[...(report.questionReview ?? [])]
                .sort((a: any, b: any) => Number(a.correct) - Number(b.correct))
                .map((q: any) => (
                  <details key={q.questionRef} className="glass-soft px-3 py-2 border-b border-white/5">
                    <summary className="flex cursor-pointer list-none items-center gap-2 text-xs">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${
                          q.correct ? 'bg-strong/20 text-strong border border-strong/30' : 'bg-weak/20 text-weak border border-weak/30'
                        }`}
                      >
                        {q.correct ? <Check size={10} strokeWidth={2} /> : <X size={10} strokeWidth={2} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{q.question}</span>
                      <span className="text-[10px] muted">{q.correct ? 'Correct' : 'Incorrect'}</span>
                    </summary>
                    <div className="mt-2 border-t border-white/10 pt-2">
                      <p className="tiny muted">
                        Your answer: <span className="text-xs">{q.studentAnswer || '—'}</span>
                      </p>
                      <p className="mt-1 text-[11px] leading-relaxed muted">
                        Correct answer: <span className="text-xs">{q.correctAnswer}</span>
                      </p>
                      {q.feedback && <p className="mt-1 text-[11px] leading-relaxed muted">{q.feedback}</p>}
                      {q.sourceLabel && (
                        <button
                          type="button"
                          className="source-chip mt-2 text-[10px]"
                          onClick={() => void openDocumentPage(activeDocument?.storage_path, null)}
                        >
                          <ChevronRight size={10} strokeWidth={1.5} />
                          {q.sourceLabel}
                        </button>
                      )}
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => openPanel('learn', { topicId: q.topicId ?? undefined })}
                        >
                          <BookOpen size={13} strokeWidth={1.5} />
                          Read the notes
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => openPanel('review')}
                        >
                          <Star size={13} strokeWidth={1.5} />
                          Add to review
                        </button>
                      </div>
                    </div>
                  </details>
                ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <button type="button" className="btn btn-primary w-full" disabled={submitting} onClick={handleRetakeWeak}>
              {submitting ? <Loader2 size={15} strokeWidth={1.5} className="spin" /> : 'Retake weak topics'}
            </button>
            <button type="button" className="btn btn-ghost w-full" onClick={handleBackToPlan}>
              Back to plan
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}
