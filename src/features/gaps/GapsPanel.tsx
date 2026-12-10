import { useMemo } from 'react'
import { Brain, Sparkles, Target } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { chipClass, dotColor, percent, strengthLabel, strengthOf } from '../../lib/utils'
import { PanelShell } from '../../components/PanelShell'

export function GapsPanel() {
  const { topics, topicStats, misconceptions, closePanel, openPanel } = useApp()

  const rows = useMemo(() => {
    const list = topics.map((topic) => {
      const stat = topicStats.find((item) => item.topic_id === topic.id) ?? null
      return { topic, stat, strength: strengthOf(stat) }
    })
    return list.sort((a, b) => {
      const aAssessed = a.strength !== 'unassessed'
      const bAssessed = b.strength !== 'unassessed'
      if (aAssessed && bAssessed) return (a.stat?.accuracy ?? 0) - (b.stat?.accuracy ?? 0)
      if (aAssessed) return -1
      if (bAssessed) return 1
      return a.topic.name.localeCompare(b.topic.name)
    })
  }, [topics, topicStats])

  return (
    <PanelShell title="Knowledge gaps" icon={Target} side="left" onClose={closePanel}>
      {rows.length === 0 ? (
        <p className="text-xs muted">Upload and process a document to map your gaps.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map(({ topic, stat, strength }) => {
            const gapCount = misconceptions.filter(
              (item) =>
                item.topicId === topic.id &&
                (item.status === 'open' || item.status === 'persisting'),
            ).length
            return (
            <div key={topic.id} className="glass-soft p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="chip-dot" style={{ background: dotColor(strength) }} />
                  <span className="truncate text-xs">{topic.name}</span>
                </div>
                <span className={chipClass(strength)}>{strengthLabel(strength)}</span>
              </div>

              {gapCount > 0 && (
                <span
                  className="mis-gap-chip mt-2"
                  title={`${gapCount} unresolved misconception${gapCount === 1 ? '' : 's'} from your quizzes`}
                >
                  <Brain size={11} strokeWidth={1.75} aria-hidden="true" />
                  {gapCount} misconception{gapCount === 1 ? '' : 's'} to clear
                </span>
              )}

              {stat && stat.questions_answered >= 3 ? (
                <>
                  <div className="progress-track mt-2">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${Math.round(stat.accuracy * 100)}%`,
                        background:
                          strength === 'weak'
                            ? 'linear-gradient(90deg, #ef7b7b, #ef7b7b)'
                            : strength === 'strong'
                              ? 'linear-gradient(90deg, #7fd6b0, #7fd6b0)'
                              : undefined,
                      }}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="tiny muted">
                      {percent(stat.accuracy)} · {stat.questions_answered} answered
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => openPanel('quiz', { topicId: topic.id })}
                    >
                      Practice this
                    </button>
                  </div>
                </>
              ) : (
                <div className="mt-2 flex items-center justify-between">
                  <span className="tiny muted">
                    {stat ? `${stat.questions_answered}/3 answered` : 'Not assessed yet'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => openPanel('quiz', { topicId: topic.id })}
                  >
                    Practice this
                  </button>
                </div>
              )}
            </div>
            )
          })}
          <div className="mt-3 flex flex-col gap-1">
            <p className="tiny uppercase tracking-wide muted">Exam simulator</p>
            <button
              type="button"
              className="btn btn-sm w-full"
              onClick={() => openPanel('exam')}
            >
              <Sparkles size={13} strokeWidth={1.5} />
              Plan your exam
            </button>
          </div>
        </div>
      )}
    </PanelShell>
  )
}
