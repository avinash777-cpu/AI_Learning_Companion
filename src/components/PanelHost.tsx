import { lazy, Suspense } from 'react'
import { useApp } from '../context/AppContext'
import { panelLoaders } from '../lib/panelLoaders'
import { PanelErrorBoundary } from './PanelErrorBoundary'

const ChatPanel = lazy(panelLoaders.ask)
const DashboardPanel = lazy(panelLoaders.dashboard)
const GapsPanel = lazy(panelLoaders.gaps)
const QuizPanel = lazy(panelLoaders.quiz)
const RoadmapPanel = lazy(panelLoaders.roadmap)
const LearnPanel = lazy(panelLoaders.learn)
const ReviewPanel = lazy(panelLoaders.review)
const ExamPanel = lazy(panelLoaders.exam)

function LoadingPanel() {
  return (
    <section
      className="glass panel-host"
      data-side="right"
      data-glass-panel
      aria-label="Loading panel"
      aria-busy="true"
    >
      <div className="panel-body">
        <div className="skeleton skeleton-title" />
        <div className="skeleton" />
        <div className="skeleton skeleton-short" />
        <div className="skeleton skeleton-block" />
      </div>
    </section>
  )
}

export function PanelHost() {
  const { panel } = useApp()

  if (!panel) return null

  const content =
    panel === 'ask' ? (
      <ChatPanel />
    ) : panel === 'quiz' ? (
      <QuizPanel />
    ) : panel === 'gaps' ? (
      <GapsPanel />
    ) : panel === 'roadmap' ? (
      <RoadmapPanel />
    ) : panel === 'learn' ? (
      <LearnPanel />
    ) : panel === 'review' ? (
      <ReviewPanel />
    ) : panel === 'exam' ? (
      <ExamPanel />
    ) : (
      <DashboardPanel />
    )

  const side: 'left' | 'right' = panel === 'review' ? 'left' : 'right'

  return (
    <PanelErrorBoundary side={side} title={panel}>
      <Suspense fallback={<LoadingPanel />}>{content}</Suspense>
    </PanelErrorBoundary>
  )
}
