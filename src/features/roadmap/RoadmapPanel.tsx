import { useState } from 'react'
import { Check, Map, RefreshCw, Sparkles } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { openDocumentPage } from '../../lib/document'
import { supabase } from '../../lib/supabase'
import { pageLabel } from '../../lib/types'
import { PanelShell } from '../../components/PanelShell'

export function RoadmapPanel() {
  const {
    activeDocId,
    activeDocument,
    roadmap,
    refreshRoadmap,
    addToast,
    closePanel,
    openPanel,
  } = useApp()
  const [busy, setBusy] = useState(false)

  const generate = async () => {
    if (!activeDocId) {
      addToast('error', 'Upload a document first.')
      return
    }
    setBusy(true)
    try {
      await api.generateRoadmap(activeDocId)
      await refreshRoadmap()
      addToast('success', 'Roadmap ready.')
    } catch (error) {
      addToast('error', (error as Error).message)
    } finally {
      setBusy(false)
    }
  }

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
    <PanelShell
      title="Roadmap"
      icon={Map}
      side="right"
      onClose={closePanel}
      headerExtra={
        <button
          type="button"
          className="icon-btn"
          aria-label="Regenerate roadmap"
          onClick={() => void generate()}
          disabled={busy || !activeDocId}
        >
          <RefreshCw size={14} strokeWidth={1.5} className={busy ? 'spin' : ''} />
        </button>
      }
    >
      {!roadmap || roadmap.steps.length === 0 ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs muted">
            Build an ordered study plan from your weakest and moderate topics.
          </p>
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={() => void generate()}
            disabled={busy || !activeDocId}
          >
            {busy ? (
              <RefreshCw size={15} strokeWidth={1.5} className="spin" />
            ) : (
              <Sparkles size={15} strokeWidth={1.5} />
            )}
            Generate roadmap
          </button>
        </div>
      ) : (
        <div className="relative flex flex-col gap-3 pl-1">
          <div
            className="absolute bottom-2 left-[13px] top-2 w-px"
            style={{ background: 'rgba(255,255,255,.14)' }}
            aria-hidden="true"
          />
          {roadmap.steps.map((step, index) => (
            <div key={step.id} className="relative flex gap-3">
              <button
                type="button"
                onClick={() => void toggle(step.id)}
                aria-label={step.done ? `Mark ${step.topic} not done` : `Mark ${step.topic} done`}
                aria-pressed={step.done}
                className="relative z-10 mt-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors"
                style={{
                  borderColor: step.done ? 'var(--strong)' : 'rgba(255,255,255,.3)',
                  background: step.done ? 'rgba(127,214,176,.22)' : 'var(--navy-950)',
                  color: step.done ? 'var(--strong)' : 'var(--text-dim)',
                }}
              >
                {step.done ? <Check size={12} strokeWidth={2} /> : <span className="text-[10px]">{index + 1}</span>}
              </button>

              <div
                className="glass-soft min-w-0 flex-1 p-3"
                style={{ opacity: step.done ? 0.6 : 1 }}
              >
                <p
                  className="text-xs"
                  style={{ textDecoration: step.done ? 'line-through' : 'none' }}
                >
                  {step.topic}
                </p>
                <p className="mt-1 text-[11px] leading-relaxed muted">{step.why}</p>
                <p className="mt-1 text-[11px] leading-relaxed">
                  <span style={{ color: 'var(--amber)' }}>Review:</span> {step.review}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {step.pages?.map((page) => (
                    <button
                      key={page}
                      type="button"
                      className="source-chip"
                      onClick={() => void openDocumentPage(activeDocument?.storage_path, page)}
                    >
                      {pageLabel(activeDocument?.name, page)}
                    </button>
                  ))}
                  <span className="tiny muted">
                    {step.estimatedMinutes} min · {step.quizSize} questions
                  </span>
                </div>

                {step.topicId && (
                  <button
                    type="button"
                    className="btn btn-sm mt-2"
                    onClick={() => openPanel('quiz', { topicId: step.topicId ?? undefined })}
                  >
                    Practice
                  </button>
                )}
              </div>
            </div>
          ))}

          <button
            type="button"
            className="btn mt-1 w-full"
            onClick={() => void generate()}
            disabled={busy}
          >
            {busy ? (
              <RefreshCw size={14} strokeWidth={1.5} className="spin" />
            ) : (
              <Sparkles size={14} strokeWidth={1.5} />
            )}
            Regenerate
          </button>
        </div>
      )}
    </PanelShell>
  )
}
