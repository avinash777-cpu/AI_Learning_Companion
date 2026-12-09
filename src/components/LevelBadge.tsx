import type { DifficultyLevel, LevelTrend } from '../lib/types'

const SHORT_LABELS: Record<DifficultyLevel, string> = { 1: 'F', 2: 'C', 3: 'H' }
const FULL_LABELS: Record<DifficultyLevel, string> = {
  1: 'Foundation',
  2: 'Core',
  3: 'Challenge',
}

export function LevelBadge({
  level,
  trend = 'steady',
  showLabel = false,
  className = '',
}: {
  level: DifficultyLevel
  trend?: LevelTrend
  showLabel?: boolean
  className?: string
}) {
  return (
    <span
      className={`level-badge level-${level}${className ? ` ${className}` : ''}`}
      title={`${FULL_LABELS[level]} level`}
      aria-label={`${FULL_LABELS[level]} level${
        trend === 'up' ? ', just moved up' : trend === 'down' ? ', just moved down' : ''
      }`}
    >
      <span className="level-badge-key" aria-hidden="true">
        {SHORT_LABELS[level]}
      </span>
      {showLabel && <span className="level-badge-label">{FULL_LABELS[level]}</span>}
      {trend !== 'steady' && (
        <span className={`level-trend level-trend-${trend}`} aria-hidden="true">
          {trend === 'up' ? '▲' : '▼'}
        </span>
      )}
    </span>
  )
}

export { FULL_LABELS as LEVEL_LABELS }
