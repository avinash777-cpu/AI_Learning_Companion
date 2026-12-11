import { useEffect } from 'react'
import { Flame, TrendingUp } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { percent } from '../../lib/utils'

function Sparkline({ values }: { values: number[] }) {
  const width = 220
  const height = 46
  const padding = 3

  if (values.length === 0) {
    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" aria-hidden="true">
        <line
          x1={padding}
          y1={height / 2}
          x2={width - padding}
          y2={height / 2}
          stroke="rgba(255,255,255,.18)"
          strokeWidth="1.5"
          strokeDasharray="4 5"
        />
      </svg>
    )
  }

  const points = values.map((value, index) => {
    const x =
      values.length === 1
        ? width / 2
        : padding + (index / (values.length - 1)) * (width - padding * 2)
    const y = height - padding - value * (height - padding * 2)
    return `${x},${y}`
  })

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full" aria-hidden="true">
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(246,181,109,.35)" />
          <stop offset="100%" stopColor="rgba(246,181,109,0)" />
        </linearGradient>
      </defs>
      <polygon
        points={`${padding},${height} ${points.join(' ')} ${width - padding},${height}`}
        fill="url(#spark-fill)"
      />
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke="var(--amber)"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {values.length === 1 && (
        <circle cx={width / 2} cy={height - padding - values[0] * (height - padding * 2)} r="2.5" fill="var(--amber)" />
      )}
    </svg>
  )
}

export function ProgressMini() {
  const { dashboard, dashboardLoading, refreshDashboard, userId } = useApp()

  useEffect(() => {
    if (userId && !dashboard && !dashboardLoading) void refreshDashboard()
  }, [userId, dashboard, dashboardLoading, refreshDashboard])

  const attempts = dashboard?.attempts ?? []
  const recent = attempts.slice(-14).map((attempt) => attempt.score)
  const lastScore = attempts.length > 0 ? attempts[attempts.length - 1].score : null
  const streak = dashboard?.streak ?? 0

  return (
    <GlassPanel as="section" className="rail-card" aria-label="Progress">
      <div className="rail-card-head">
        <h2 className="panel-title">Progress</h2>
        <TrendingUp size={15} strokeWidth={1.5} className="muted" />
      </div>

      <div className="rail-card-body">
        <div className="mt-2 flex items-baseline gap-2">
          <span className="text-2xl font-medium" style={{ fontFamily: 'var(--font-heading)' }}>
            {lastScore === null ? '—' : percent(lastScore)}
          </span>
          <span className="tiny muted">latest score</span>
        </div>

        <div className="mt-1">
          <Sparkline values={recent} />
        </div>

        <div className="mt-1 flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5" style={{ color: streak > 0 ? 'var(--amber)' : undefined }}>
            <Flame size={14} strokeWidth={1.5} />
            {streak} day{streak === 1 ? '' : 's'} streak
          </span>
          <span className="tiny muted">{attempts.length} attempts</span>
        </div>
      </div>
    </GlassPanel>
  )
}
