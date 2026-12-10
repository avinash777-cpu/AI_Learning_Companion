import type { ComponentType } from 'react'

export type PanelLoaderKey = 'ask' | 'quiz' | 'gaps' | 'roadmap' | 'dashboard' | 'learn' | 'review' | 'exam'

type PanelModule = { default: ComponentType }

export const panelLoaders: Record<PanelLoaderKey, () => Promise<PanelModule>> = {
  ask: () => import('../features/chat/ChatPanel').then((module) => ({ default: module.ChatPanel })),
  quiz: () =>
    import('../features/quiz/QuizPanel').then((module) => ({ default: module.QuizPanel })),
  gaps: () =>
    import('../features/gaps/GapsPanel').then((module) => ({ default: module.GapsPanel })),
  roadmap: () =>
    import('../features/roadmap/RoadmapPanel').then((module) => ({
      default: module.RoadmapPanel,
    })),
  dashboard: () =>
    import('../features/dashboard/DashboardPanel').then((module) => ({
      default: module.DashboardPanel,
    })),
  learn: () =>
    import('../features/topics/LearnPanel').then((module) => ({ default: module.LearnPanel })),
  review: () =>
    import('../features/review/ReviewPanel').then((module) => ({
      default: module.ReviewPanel,
    })),
  exam: () =>
    import('../features/exam/ExamPanel').then((module) => ({ default: module.ExamPanel })),
}

export function prefetchPanel(key: PanelLoaderKey) {
  void panelLoaders[key]().catch(() => {})
}

export function scheduleIdlePrefetchAll() {
  const run = () => {
    for (const key of Object.keys(panelLoaders) as PanelLoaderKey[]) prefetchPanel(key)
  }

  if (typeof window === 'undefined') return () => {}

  const idleWindow = window as Window & {
    requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }

  if (idleWindow.requestIdleCallback) {
    const id = idleWindow.requestIdleCallback(run, { timeout: 3000 })
    return () => idleWindow.cancelIdleCallback?.(id)
  }

  const id = window.setTimeout(run, 2000)
  return () => clearTimeout(id)
}
