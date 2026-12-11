import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ArrowRight, Clock, Flame, LayoutDashboard, Sparkles } from 'lucide-react'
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

  return (
    <PanelShell title="Dashboard" icon={LayoutDashboard} side="right" wide onClose={closePanel}>
      {dashboardLoading && !dashboard ? (
        <p className="text-xs muted">Loading progress…</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="stat-tile">
              <p className="tiny muted">Avg score</p>
              <p className="mt-1 text-xl font-medium">{avgScore === null ? '—' : percent(avgScore)}</p>
            </div>
            <div className="stat-tile">
              <p className="tiny muted">Quizzes taken</p>
              <p className="mt-1 text-xl font-medium">{attempts.length}</p>
            </div>
            <div className="stat-tile">
              <p className="tiny muted">Topics mastered</p>
              <p className="mt-1 text-xl font-medium">{mastered}</p>
            </div>
            <div className="stat-tile">
              <p className="tiny muted">Weakest topic</p>
              <p className="mt-1 truncate text-sm font-medium" title={weakest?.topic?.name}>
                {weakest?.topic?.name ?? '—'}
              </p>
            </div>
          </div>

          {recommendations.length > 0 && (
            <div className="glass-soft p-3">
              <p className="tiny uppercase tracking-wide muted">Recommended next</p>
              <ul className="rec-list mt-2">
                {recommendations.map((recommendation, index) => (
                  <li key={`${recommendation.type}-${recommendation.topicId}-${index}`}>
                    <button
                      type="button"
                      className="rec-item"
                      onClick={() => openRecommendation(recommendation)}
                    >
                      <span className="rec-type">
                        {RECOMMENDATION_LABELS[recommendation.type]}
                      </span>
                      <span className="rec-body">
                        <span className="rec-topic">{recommendation.topic}</span>
                        <span className="rec-reason">{recommendation.reason}</span>
                      </span>
                      <ArrowRight
                        size={13}
                        strokeWidth={1.5}
                        className="rec-arrow"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summary && (
            <div className="glass-soft p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="mb-0 text-xs font-medium">Review</h3>
                <Clock size={13} strokeWidth={1.5} className="muted" />
              </div>
              <div className="flex items-center gap-3 text-xs mb-3">
                <span className="flex-1">
                  <span className="block text-[11px] font-medium">{summary.dueNow}</span>
                  <span className="block text-[10px] muted">due now</span>
                </span>
                <span className="flex-1">
                  <span className="block text-[11px] font-medium">{summary.newCards}</span>
                  <span className="block text-[10px] muted">new cards</span>
                </span>
                {summary.nextDue && (
                  <span className="flex-1">
                    <span className="block text-[11px] font-medium">
                      {new Date(summary.nextDue).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                    <span className="block text-[10px] muted">next due</span>
                  </span>
                )}
              </div>
              {summary.perTopic.length > 0 && (
                <div className="mt-2">
                  <p className="text-[10px] muted mb-1">Retention (last 10 ratings)</p>
                  {summary.perTopic.map((p) => (
                    <p key={p.topicId} className="text-[10px] leading-relaxed">
                      {p.topicName}:{' '}
                      {p.retention != null ? percent(p.retention) : 'Not enough data yet'}
                    </p>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-7 gap-[2px] mb-3" style={{ minHeight: 120 }}>
                {summary.forecast14d.map((day) => (
                  <div
                    key={day.date}
                    className="aspect-square rounded-sm"
                    style={{
                      background: day.due > 0 ? 'rgba(246,181,109,.35)' : 'rgba(255,255,255,.06)',
                    }}
                    title={`${day.date}: ${day.due} due`}
                  />
                ))}
              </div>
              <p className="mt-1 text-[10px] muted text-center">14-day forecast · amber = due</p>
              {summary.dueNow === 0 && summary.newCards === 0 ? (
                <p className="text-[10px] muted text-center mt-2">
                  No cards yet. Open a topic&apos;s notes to create flashcards.
                </p>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm w-full mt-2"
                  onClick={() => openPanel('review')}
                >
                  {summary.dueNow > 0
                    ? `${summary.dueNow} due`
                    : `${summary.newCards} new`}
                </button>
              )}
            </div>
          )}

          <div>
            <h3 className="mb-2 text-xs font-medium">Score over time</h3>
            {lineData.length === 0 ? (
              <p className="text-xs muted">Take a quiz to start your trend.</p>
            ) : (
              <div style={{ height: 132 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={lineData} margin={{ top: 6, right: 6, bottom: 0, left: -22 }}>
                    <XAxis
                      dataKey="date"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'rgba(255,255,255,.6)', fontSize: 13 }}
                      interval="preserveStartEnd"
                    />
                    <YAxis hide domain={[0, 100]} />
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
                      strokeWidth={2}
                      dot={{ r: 2.5, fill: 'var(--amber)', strokeWidth: 0 }}
                      activeDot={{ r: 4, fill: 'var(--amber)' }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-xs font-medium">Topic accuracy</h3>
            {barData.length === 0 ? (
              <p className="text-xs muted">Assess at least 3 questions per topic to compare.</p>
            ) : (
              <div style={{ height: Math.max(130, barData.length * 28) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={barData}
                    layout="vertical"
                    margin={{ top: 0, right: 8, bottom: 0, left: 0 }}
                    barCategoryGap={6}
                  >
                    <XAxis type="number" hide domain={[0, 100]} />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={78}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: 'rgba(255,255,255,.7)', fontSize: 13 }}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      itemStyle={{ color: '#fff' }}
                      cursor={{ fill: 'rgba(255,255,255,.05)' }}
                      formatter={(value) => [`${value}%`, 'Accuracy']}
                    />
                    <Bar dataKey="accuracy" radius={[0, 5, 5, 0]}>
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
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-medium">Activity</h3>
              <span
                className="flex items-center gap-1 text-xs"
                style={{ color: streak > 0 ? 'var(--amber)' : 'var(--text-dim)' }}
              >
                <Flame size={13} strokeWidth={1.5} />
                {streak} day{streak === 1 ? '' : 's'}
              </span>
            </div>
            <div
              className="grid gap-[3px]"
              style={{ gridTemplateRows: 'repeat(7, 1fr)', gridAutoFlow: 'column' }}
              role="img"
              aria-label={`Study activity for the last 12 weeks. Current streak ${streak} days.`}
            >
              {heatmap.map((cell) => (
                <div
                  key={cell.date}
                  title={`${cell.date} · ${cell.events} events · ${cell.minutes} min`}
                  style={{
                    width: '100%',
                    aspectRatio: '1 / 1',
                    borderRadius: 3,
                    background: heatColor(cell.events),
                  }}
                />
              ))}
            </div>
            <p className="tiny muted mt-2">Last 12 weeks</p>
          </div>

          <div className="glass-soft p-3">
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="mb-0 text-xs font-medium">Exam simulator</h3>
              <Sparkles size={13} strokeWidth={1.5} className="muted" />
            </div>
            {exams.length === 0 ? (
              <p className="text-xs muted">No exams yet. Plan your first mock exam from Next steps.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {exams.map((exam) => (
                  <li key={exam.id} className="flex items-center gap-2 text-[10px]">
                    <span className="min-w-0 flex-1 truncate">{exam.title}</span>
                    <span className="text-[10px] muted">{exam.status}</span>
                    {exam.percentage != null && (
                      <span className="text-[10px] font-medium">{percent(exam.percentage)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-[10px] muted">
              Recent attempts · <span className="text-xs">{exams.length} exam{exams.length === 1 ? '' : 's'}</span>
            </p>
            <button
              type="button"
              className="btn btn-sm w-full mt-2"
              onClick={() => openPanel('exam')}
            >
              Plan your exam
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}
