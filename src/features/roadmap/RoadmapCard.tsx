import { Check, Map, Sparkles } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { supabase } from '../../lib/supabase'

export function RoadmapCard() {
  const { roadmap, refreshRoadmap, addToast, openPanel } = useApp()

  const steps = (roadmap?.steps ?? []).filter((step) => !step.done).slice(0, 3)

  const toggle = async (stepId: string) => {
    if (!roadmap) return
    const nextSteps = roadmap.steps.map((step) =>
      step.id === stepId ? { ...step, done: !step.done } : step,
    )
    const { error } = await supabase
      .from('roadmaps')
      .update({ steps: nextSteps })
      .eq('id', roadmap.id)
    if (error) {
      addToast('error', error.message)
      return
    }
    await refreshRoadmap()
  }

  return (
    <GlassPanel as="section" className="rail-card" aria-label="Roadmap">
      <div className="flex items-center justify-between">
        <h2 className="panel-title">Next steps</h2>
        <Map size={15} strokeWidth={1.5} className="muted" />
      </div>

      {steps.length === 0 ? (
        <div className="mt-3">
          <p className="text-xs muted">
            {roadmap ? 'All steps complete. Nice work.' : 'Generate a personalized roadmap.'}
          </p>
          <button
            type="button"
            className="btn btn-sm mt-3"
            onClick={() => openPanel('roadmap')}
          >
            <Sparkles size={13} strokeWidth={1.5} />
            {roadmap ? 'View roadmap' : 'Build roadmap'}
          </button>
        </div>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {steps.map((step, index) => (
            <li key={step.id} className="flex items-start gap-2">
              <button
                type="button"
                onClick={() => void toggle(step.id)}
                aria-label={`Mark ${step.topic} done`}
                className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors"
                style={{
                  borderColor: 'rgba(255,255,255,.28)',
                  background: 'rgba(255,255,255,.06)',
                }}
              >
                <Check size={11} strokeWidth={2} style={{ opacity: 0 }} />
              </button>
              <div className="min-w-0">
                <p className="truncate text-xs">
                  <span className="muted">{index + 1}.</span> {step.topic}
                </p>
                <p className="tiny muted">
                  {step.estimatedMinutes} min · {step.quizSize} questions
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </GlassPanel>
  )
}
