import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { chipClass, dotColor, strengthLabel, strengthOf } from '../../lib/utils'

export function TopicsCard() {
  const { topics, topicStats, activeDocument } = useApp()

  return (
    <GlassPanel as="section" className="rail-card topics-card" aria-label="Topics" style={{ flex: '1 1 auto', minHeight: '140px' }}>
      <div className="flex items-center justify-between">
        <h2 className="panel-title">Topics</h2>
        <span className="tiny muted">{topics.length}</span>
      </div>

      {topics.length === 0 ? (
        <p className="mt-3 text-xs muted">
          {activeDocument
            ? activeDocument.status === 'ready'
              ? 'No topics were found in this document.'
              : 'Topics appear after processing.'
            : 'Upload a document to see topics.'}
        </p>
      ) : (
        <div className="topics-scroll">
          <div className="mt-3 flex flex-wrap gap-1.5">
            {topics.map((topic) => {
              const stat = topicStats.find((item) => item.topic_id === topic.id)
              const strength = strengthOf(stat)
              return (
                <span
                  key={topic.id}
                  className={chipClass(strength)}
                  title={`${topic.name} — ${strengthLabel(strength)}${
                    topic.summary ? `\n${topic.summary}` : ''
                  }`}
                >
                  <span className="chip-dot" style={{ background: dotColor(strength) }} />
                  <span className="truncate">{topic.name}</span>
                </span>
              )
            })}
          </div>
        </div>
      )}

      {topics.length > 0 && (
        <div className="mt-3 flex items-center gap-3 text-[10px] muted">
          <span className="flex items-center gap-1">
            <span className="chip-dot" style={{ background: 'var(--strong)' }} /> Strong
          </span>
          <span className="flex items-center gap-1">
            <span className="chip-dot" style={{ background: 'var(--moderate)' }} /> Moderate
          </span>
          <span className="flex items-center gap-1">
            <span className="chip-dot" style={{ background: 'var(--weak)' }} /> Weak
          </span>
        </div>
      )}
    </GlassPanel>
  )
}
