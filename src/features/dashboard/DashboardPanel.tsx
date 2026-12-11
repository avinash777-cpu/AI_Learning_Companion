import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowRight,
  CalendarDays,
  Clock,
  Flame,
  Layers,
  LayoutDashboard,
  Sparkles,
  Target,
  Trophy,
  TrendingUp,
} from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import type { Recommendation, RecommendationType, ReviewSummary } from '../../lib/types'
import { percent, shortDate, strengthOf } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

const RECOMMENDATION_LABELS: Record<RecommendationType, string> = {
  review_now: 'Review now',
  review_notes_simple: 'Simplify',
  clear_misconception: 'Clear gap',
  quiz_foundation: 'Foundation quiz',
  quiz_core: 'Core quiz',
  quiz_challenge: 'Challenge quiz',
  move_on: 'Ready to move on',
}

const tooltipStyle = {
  background: 'rgba(15,26,46,.94)',
  border: '1px solid rgba(255,255,255,.18)',
  borderRadius: 12,
  fontSize: 13,
  color: '#fff',
  boxShadow: '0 12px 30px rgba(0,0,0,.45)',
}

function MetricTile({
  icon: Icon,
  label,
  value,
  hint,
  text = false,
}: {
  icon: LucideIcon
  label: string
  value: string | number
  hint?: string
  text?: boolean
}) {
  const isNumeric = typeof value === 'number'
  const animated = useCountUp(isNumeric ? value : 0)
  const shown = isNumeric ? animated : value
  return (
    <div className="dash-stat">
      <span className="dash-stat-icon">
        <Icon size={16} strokeWidth={1.5} />
      </span>
      <p className="tiny muted">{label}</p>
      <p className={`dash-stat-value ${text ? 'is-text' : ''}`} title={typeof value === 'string' ? value : undefined}>
        {shown}
      </p>
      {hint && <p className="tiny muted dash-stat-hint">{hint}</p>}
    </div>
  )
}

function useCountUp(target: number, duration = 700): number {
  const [value, setValue] = useState(target)
  const fromRef = useRef(target)
  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced || duration <= 0) {
      fromRef.current = target
      setValue(target)
      return
    }
    const from = fromRef.current
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      setValue(Math.round(from + (target - from) * eased))
      if (progress < 1) raf = requestAnimationFrame(tick)
      else fromRef.current = target
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      fromRef.current = target
    }
  }, [target, duration])
  return value
}

function localISODate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function heatColor(events: number): string {
  if (events <= 0) return 'rgba(255,255,255,.06)'
  if (events === 1) return 'rgba(246,181,109,.35)'
  if (events === 2) return 'rgba(246,181,109,.55)'
  if (events === 3) return 'rgba(246,181,109,.72)'
  return 'rgba(246,181,109,.9)'
}

export function DashboardPanel() {
  const {
    dashboard,
    dashboardLoading,
    refreshDashboard,
    recommendations,
    openPanel,
    userId,
    closePanel,
  } = useApp()

  const openRecommendation = (recommendation: Recommendation) => {
    if (recommendation.target.panel === 'review') {
      openPanel('review')
      return
    }
    if (recommendation.target.panel === 'learn') {
      openPanel('learn', { topicId: recommendation.target.topicId })
      return
    }
    if (recommendation.target.panel === 'quiz') {
      openPanel('quiz', {
        topicId: recommendation.target.topicId,
        level: recommendation.target.level,
      })
      return
    }
    openPanel('gaps')
  }

  useEffect(() => {
    if (userId) void refreshDashboard()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  const attempts = dashboard?.attempts ?? []
  const stats = dashboard?.stats ?? []
  const activity = dashboard?.activity ?? []
  const streak = dashboard?.streak ?? 0
  const [summary, setSummary] = useState<ReviewSummary | null>(null)
  const [exams, setExams] = useState<{ id: string; title: string; status: string; percentage: number | null; startedAt: string | null }[]>([])
  const [tab, setTab] = useState<'overview' | 'review' | 'exams'>('overview')
  const [showAllRecs, setShowAllRecs] = useState(false)

  const loadExams = useCallback(async () => {
    if (!userId) return
    try {
      const { attempts } = await api.listExams()
      setExams(
        attempts
          .filter((a) => a.status === 'submitted' || a.status === 'expired')
          .map((a) => ({
            id: a.id,
            title: a.title ?? 'Exam',
            status: a.status,
            percentage: a.percentage,
            startedAt: a.startedAt,
          }))
          .sort(
            (a, b) =>
              new Date(b.startedAt ?? '').getTime() - new Date(a.startedAt ?? '').getTime(),
          )
          .slice(0, 5)
      )
    } catch {
      // Recent exams are a bonus; silence failures.
    }
  }, [userId, api])

  useEffect(() => {
    if (userId) void loadExams()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, loadExams])

  const loadSummary = useCallback(async () => {
    if (!userId) return
    try {
      const summary = await api.getReviewsSummary()
      setSummary(summary)
    } catch {
      // Review summary is a bonus; silence failures so they never surface a toast.
    }
  }, [userId])

  useEffect(() => {
    if (userId) void loadSummary()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, loadSummary])

  const lineData = attempts.map((attempt) => ({
    date: shortDate(attempt.created_at),
    score: Math.round(attempt.score * 100),
  }))

  const assessedStats = stats.filter((stat) => stat.questions_answered >= 3)
  const barData = [...assessedStats]
    .sort((a, b) => a.accuracy - b.accuracy)
    .map((stat) => ({
      name: stat.topic?.name ?? 'Topic',
      accuracy: Math.round(stat.accuracy * 100),
      strength: strengthOf(stat),
    }))

  const avgScore =
    attempts.length > 0 ? attempts.reduce((sum, item) => sum + item.score, 0) / attempts.length : null
  const mastered = assessedStats.filter((stat) => stat.accuracy >= 0.75).length
  const weakest = [...assessedStats].sort((a, b) => a.accuracy - b.accuracy)[0]
  const weakestTopic = weakest?.topic ?? null

  const heatmap = useMemo(() => {
    const byDate = new Map(activity.map((day) => [day.date, day]))
    const cells: { date: string; events: number; minutes: number }[] = []
    const cursor = new Date()
    cursor.setHours(12, 0, 0, 0)
    cursor.setDate(cursor.getDate() - 83)
    for (let i = 0; i < 84; i += 1) {
      const key = localISODate(cursor)
      const entry = byDate.get(key)
      cells.push({ date: key, events: entry?.events ?? 0, minutes: entry?.minutes ?? 0 })
      cursor.setDate(cursor.getDate() + 1)
    }
    return cells
  }, [activity])

  const visibleRecs = showAllRecs ? recommendations : recommendations.slice(0, 3)
  const forecastData = summary?.forecast14d.map((day, i) => ({
    date: day.date,
    label: new Date(day.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    due: day.due,
    order: i,
  })) ?? []

  return (
    <PanelShell title="Dashboard" icon={LayoutDashboard} side="right" wide onClose={closePanel}>
      {dashboardLoading && !dashboard ? (
        <p className="text-sm muted">Loading progress…</p>
      ) : (
        <div className="dash-page flex flex-col gap-4">
          <section className="dash-hero">
            <div className="min-w-0">
              <p className="tiny uppercase tracking-wide muted">Learning snapshot</p>
              <p className="dash-hero-score">{avgScore === null ? '—' : percent(avgScore)}</p>
              <p className="tiny muted">
                {attempts.length > 0
                  ? `Average across ${attempts.length} quiz${attempts.length === 1 ? '' : 'zes'}`
                  : 'Take a quiz to unlock your snapshot'}
              </p>
            </div>
            <div
              className="dash-ring"
              style={{
                background: `conic-gradient(var(--amber) ${
                  avgScore === null ? 0 : Math.round(avgScore * 360)
                }deg, rgba(255,255,255,.1) 0)`,
              }}
              role="img"
              aria-label={avgScore === null ? 'No average score yet' : `Average score ${percent(avgScore)}`}
            >
              <div className="dash-ring-inner">
                <strong>{avgScore === null ? '—' : `${Math.round(avgScore * 100)}%`}</strong>
                <span>avg</span>
              </div>
            </div>
          </section>

          <div className="dash-grid">
            <MetricTile
              icon={Layers}
              label="Quizzes taken"
              value={attempts.length}
              hint="All attempts"
            />
            <MetricTile
              icon={Trophy}
              label="Topics mastered"
              value={mastered}
              hint="75%+ accuracy"
            />
            <MetricTile
              icon={Flame}
              label="Study streak"
              value={`${streak} day${streak === 1 ? '' : 's'}`}
              hint={streak > 0 ? 'Keep it going' : 'Start today'}
            />
            <MetricTile
              icon={CalendarDays}
              label="Cards due"
              value={summary?.dueNow ?? 0}
              hint="Due now"
            />
          </div>

          <div className="dash-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              className={`dash-tab ${tab === 'overview' ? 'is-active' : ''}`}
              onClick={() => setTab('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'review'}
              className={`dash-tab ${tab === 'review' ? 'is-active' : ''}`}
              onClick={() => setTab('review')}
            >
              Review
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'exams'}
              className={`dash-tab ${tab === 'exams' ? 'is-active' : ''}`}
              onClick={() => setTab('exams')}
            >
              Exams
            </button>
          </div>

          {tab === 'overview' && (
            <>
              {weakestTopic && (
                <div className="dash-focus">
                  <span className="dash-focus-icon">
                    <Target size={18} strokeWidth={1.5} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="tiny uppercase tracking-wide muted">Focus next</p>
                    <p className="dash-focus-title truncate" title={weakestTopic.name}>
                      {weakestTopic.name}
                    </p>
                    <p className="tiny muted">
                      {percent(weakest.accuracy)} accuracy · {weakest.questions_answered} questions answered
                    </p>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Open notes for ${weakestTopic.name}`}
                    onClick={() => openPanel('learn', { topicId: weakestTopic.id })}
                  >
                    <ArrowRight size={16} strokeWidth={1.5} />
                  </button>
                </div>
              )}

              {recommendations.length > 0 && (
                <section className="dash-card">
                  <div className="dash-section-head">
                    <div>
                      <h3>Recommended next</h3>
                      <p className="tiny muted">Personalized from your progress</p>
                    </div>
                    <span className="dash-count">{recommendations.length}</span>
                  </div>
                  <ul className="rec-list mt-3">
                    {visibleRecs.map((recommendation, index) => (
                      <li key={`${recommendation.type}-${recommendation.topicId}-${index}`}>
                        <button
                          type="button"
                          className="rec-item"
                          onClick={() => openRecommendation(recommendation)}
                        >
                          <div className="rec-flex">
                            <span className="rec-type">
                              {RECOMMENDATION_LABELS[recommendation.type]}
                            </span>
                            <span className="rec-body">
                              <span className="rec-topic">{recommendation.topic}</span>
                              <span className="rec-reason">{recommendation.reason}</span>
                            </span>
                          </div>
                          <ArrowRight
                            size={15}
                            strokeWidth={1.5}
                            className="rec-arrow"
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {recommendations.length > 3 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost mt-3 w-full"
                      onClick={() => setShowAllRecs((prev) => !prev)}
                    >
                      {showAllRecs ? 'Show fewer' : 'Show more'}
                    </button>
                  )}
                </section>
              )}

              {summary && (
                <section className="dash-card">
                  <div className="dash-section-head">
                    <div>
                      <h3>Reviews</h3>
                      <p className="tiny muted">Spaced repetition queue</p>
                    </div>
                    <Clock size={16} strokeWidth={1.5} className="muted" />
                  </div>

                  <div className="dash-review-stats">
                    <div>
                      <span className="dash-review-value">{summary.dueNow}</span>
                      <span className="tiny muted">due now</span>
                    </div>
                    <div>
                      <span className="dash-review-value">{summary.newCards}</span>
                      <span className="tiny muted">new cards</span>
                    </div>
                    <div>
                      <span className="dash-review-value">
                        {summary.nextDue
                          ? new Date(summary.nextDue).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                          : '—'}
                      </span>
                      <span className="tiny muted">next due</span>
                    </div>
                  </div>

                  <div className="dash-forecast">
                    <ResponsiveContainer width="100%" height={120}>
                      <BarChart
                        data={forecastData}
                        layout="vertical"
                        margin={{ top: 4, right: 8, bottom: 0, left: 56 }}
                        barCategoryGap={8}
                      >
                        <XAxis type="number" hide domain={[0, Math.max(1, ...forecastData.map((d) => d.due))]} />
                        <YAxis
                          type="category"
                          dataKey="label"
                          width={56}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: 'rgba(255,255,255,.72)', fontSize: 13 }}
                        />
                        <Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${value} due`]} />
                        <Bar dataKey="due" radius={[0, 7, 7, 0]} barSize={10}>
                          {forecastData.map(() => (
                            <Cell key={`fc-${Math.random()}`} fill="var(--amber)" />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="dash-forecast-foot">
                    <span>14-day forecast</span>
                    <span>amber = due</span>
                  </div>

                  {summary.perTopic.length > 0 && (
                    <div className="dash-retention">
                      <p className="tiny uppercase tracking-wide muted">Retention · last 10 ratings</p>
                      {summary.perTopic.map((p) => (
                        <div key={p.topicId} className="retention-row">
                          <div className="retention-meta">
                            <span className="truncate">{p.topicName}</span>
                            <span className="muted">
                              {p.retention != null ? percent(p.retention) : 'Not enough data'}
                            </span>
                          </div>
                          {p.retention != null && (
                            <div className="retention-track">
                              <span style={{ width: `${Math.round(p.retention * 100)}%` }} />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {summary.dueNow === 0 && summary.newCards === 0 ? (
                    <p className="tiny muted dash-empty-note">
                      No cards yet. Open a topic's notes to create flashcards.
                    </p>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary w-full mt-3"
                      onClick={() => openPanel('review')}
                    >
                      {summary.dueNow > 0 ? `${summary.dueNow} due` : `${summary.newCards} new`}
                      <ArrowRight size={15} strokeWidth={1.5} />
                    </button>
                  )}
                </section>
              )}

              <section className="dash-card">
                <div className="dash-section-head">
                  <div>
                    <h3>Score over time</h3>
                    <p className="tiny muted">Quiz accuracy across attempts</p>
                  </div>
                  <TrendingUp size={16} strokeWidth={1.5} className="muted" />
                </div>
                {lineData.length === 0 ? (
                  <p className="text-sm muted mt-3">Take a quiz to start your trend.</p>
                ) : (
                  <div className="dash-chart" style={{ height: 168 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={lineData} margin={{ top: 12, right: 8, bottom: 0, left: -20 }}>
                        <CartesianGrid vertical={false} stroke="rgba(255,255,255,.08)" strokeDasharray="3 6" />
                        <XAxis
                          dataKey="date"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: 'rgba(255,255,255,.6)', fontSize: 13 }}
                          interval="preserveStartEnd"
                        />
                        <YAxis hide domain={[0, 100]} />
                        <ReferenceLine y={75} stroke="rgba(255,255,255,.24)" strokeDasharray="4 5" />
                        <Tooltip
                          contentStyle={tooltipStyle}
                          labelStyle={{ color: 'rgba(255,255,255,.6)' }}
                          itemStyle={{ color: '#fff' }}
                          formatter={(value) => [`${value}%`, 'Score']}
                        />
                        <Line
                          type="monotone"
                          dataKey="score"
                          stroke="var(--amber)"
                          strokeWidth={2.5}
                          dot={{ r: 2.5, fill: 'var(--amber)', strokeWidth: 0 }}
                          activeDot={{ r: 4.5, fill: 'var(--amber)' }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <p className="tiny muted dash-chart-note">Dashed line marks the 75% mastery target.</p>
              </section>

              <section className="dash-card">
                <div className="dash-section-head">
                  <div>
                    <h3>Topic accuracy</h3>
                    <p className="tiny muted">Assessed topics, weakest first</p>
                  </div>
                  <div className="dash-legend">
                    <span><i style={{ background: 'var(--weak)' }} />Weak</span>
                    <span><i style={{ background: 'var(--moderate)' }} />Moderate</span>
                    <span><i style={{ background: 'var(--strong)' }} />Strong</span>
                  </div>
                </div>
                {barData.length === 0 ? (
                  <p className="text-sm muted mt-3">Assess at least 3 questions per topic to compare.</p>
                ) : (
                  <div className="dash-chart" style={{ height: Math.max(150, barData.length * 34) }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={barData}
                        layout="vertical"
                        margin={{ top: 4, right: 8, bottom: 0, left: 0 }}
                        barCategoryGap={8}
                      >
                        <XAxis type="number" hide domain={[0, 100]} />
                        <YAxis
                          type="category"
                          dataKey="name"
                          width={96}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: 'rgba(255,255,255,.72)', fontSize: 13 }}
                        />
                        <Tooltip
                          contentStyle={tooltipStyle}
                          itemStyle={{ color: '#fff' }}
                          cursor={{ fill: 'rgba(255,255,255,.05)' }}
                          formatter={(value) => [`${value}%`, 'Accuracy']}
                        />
                        <Bar dataKey="accuracy" radius={[0, 7, 7, 0]} barSize={12}>
                          {barData.map((entry) => (
                            <Cell
                              key={entry.name}
                              fill={
                                entry.strength === 'strong'
                                  ? 'var(--strong)'
                                  : entry.strength === 'moderate'
                                    ? 'var(--moderate)'
                                    : 'var(--weak)'
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </section>

              <section className="dash-card">
                <div className="dash-section-head">
                  <div>
                    <h3>Activity</h3>
                    <p className="tiny muted">Last 12 weeks of study</p>
                  </div>
                  <span
                    className="dash-streak"
                    style={{ color: streak > 0 ? 'var(--amber)' : 'var(--text-dim)' }}
                  >
                    <Flame size={14} strokeWidth={1.5} />
                    {streak} day{streak === 1 ? '' : 's'}
                  </span>
                </div>
                <div
                  className="dash-heat"
                  role="img"
                  aria-label={`Study activity for the last 12 weeks. Current streak ${streak} days.`}
                >
                  {heatmap.map((cell) => (
                    <div
                      key={cell.date}
                      className="dash-heat-cell"
                      title={`${cell.date} · ${cell.events} events · ${cell.minutes} min`}
                      style={{ background: heatColor(cell.events) }}
                    />
                  ))}
                </div>
                <div className="dash-heat-foot">
                  <span>Last 12 weeks</span>
                  <span className="dash-heat-legend">
                    Less
                    {[0, 1, 2, 3, 4].map((level) => (
                      <i key={level} style={{ background: heatColor(level) }} />
                    ))}
                    More
                  </span>
                </div>
              </section>
            </>
          )}

          {tab === 'review' && summary && (
            <section className="dash-card dash-review-card">
              <div className="dash-section-head">
                <div>
                  <h3>Review card</h3>
                  <p className="tiny muted">Due now · spaced repetition</p>
                </div>
                <Clock size={16} strokeWidth={1.5} className="muted" />
              </div>

              <div className="dash-review-stats">
                <div>
                  <span className="dash-review-value">{summary.dueNow}</span>
                  <span className="tiny muted">due now</span>
                </div>
                <div>
                  <span className="dash-review-value">{summary.newCards}</span>
                  <span className="tiny muted">new cards</span>
                </div>
              </div>

              <div className="dash-forecast">
                <ResponsiveContainer width="100%" height={120}>
                  <BarChart
                    data={forecastData}
                    layout="vertical"
                    margin={{ top: 4, right: 8, bottom: 0, left: 56 }}
                    barCategoryGap={8}
                  >
                    <XAxis type="number" hide domain={[0, Math.max(1, ...forecastData.map((d) => d.due))]} />
                    <YAxis
                      type="category"
                      dataKey="label"
                      width={56}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'rgba(255,255,255,.72)', fontSize: 13 }}
                    />
                    <Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${value} due`]} />
                    <Bar dataKey="due" radius={[0, 7, 7, 0]} barSize={10}>
                      {forecastData.map(() => (
                        <Cell key={`rc-${Math.random()}`} fill="var(--amber)" />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="dash-forecast-foot">
                <span>14-day forecast</span>
                <span>amber = due</span>
              </div>

              {summary.perTopic.length > 0 && (
                <div className="dash-retention">
                  <p className="tiny uppercase tracking-wide muted">Retention · last 10 ratings</p>
                  {summary.perTopic.map((p) => (
                    <div key={p.topicId} className="retention-row">
                      <div className="retention-meta">
                        <span className="truncate">{p.topicName}</span>
                        <span className="muted">
                          {p.retention != null ? percent(p.retention) : 'Not enough data'}
                        </span>
                      </div>
                      {p.retention != null && (
                        <div className="retention-track">
                          <span style={{ width: `${Math.round(p.retention * 100)}%` }} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="btn btn-primary w-full mt-3"
                onClick={() => openPanel('review')}
              >
                {summary.dueNow > 0 ? `${summary.dueNow} due` : `${summary.newCards} new`}
                <ArrowRight size={15} strokeWidth={1.5} />
              </button>
            </section>
          )}

          {tab === 'exams' && (
            <section className="dash-card">
              <div className="dash-section-head">
                <div>
                  <h3>Exam simulator</h3>
                  <p className="tiny muted">Recent mock exams</p>
                </div>
                <Sparkles size={16} strokeWidth={1.5} className="muted" />
              </div>
              {exams.length === 0 ? (
                <p className="text-sm muted mt-3">No exams yet. Plan your first mock exam from Next steps.</p>
              ) : (
                <ul className="exam-list mt-3">
                  {exams.map((exam) => (
                    <li key={exam.id}>
                      <span className="exam-title truncate">{exam.title}</span>
                      {exam.percentage != null && (
                        <span className="exam-score">{percent(exam.percentage)}</span>
                      )}
                      <span className="exam-status">{exam.status}</span>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="btn btn-sm w-full mt-3"
                onClick={() => openPanel('exam')}
              >
                Plan your exam
              </button>
              <p className="tiny muted dash-chart-note">
                {exams.length} recent exam{exams.length === 1 ? '' : 's'}
              </p>
            </section>
          )}
        </div>
      )}
    </PanelShell>
  )
}
