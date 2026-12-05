import type { Strength, TopicStat } from './types'

export const MIN_QUESTIONS_FOR_STRENGTH = 3

export function strengthOf(stat?: TopicStat | null): Strength {
  if (!stat || stat.questions_answered < MIN_QUESTIONS_FOR_STRENGTH) return 'unassessed'
  const accuracy = stat.accuracy * 100
  if (accuracy >= 75) return 'strong'
  if (accuracy >= 50) return 'moderate'
  return 'weak'
}

export function strengthLabel(strength: Strength): string {
  switch (strength) {
    case 'strong':
      return 'Strong'
    case 'moderate':
      return 'Moderate'
    case 'weak':
      return 'Weak'
    default:
      return 'Unassessed'
  }
}

export function chipClass(strength: Strength): string {
  return `chip chip-${strength}`
}

export function dotColor(strength: Strength): string {
  switch (strength) {
    case 'strong':
      return 'var(--strong)'
    case 'moderate':
      return 'var(--moderate)'
    case 'weak':
      return 'var(--weak)'
    default:
      return 'rgba(255,255,255,.45)'
  }
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatBytes(bytes: number | null): string {
  if (!bytes) return ''
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

