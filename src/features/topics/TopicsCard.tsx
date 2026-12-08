import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { dotColor, strengthLabel, strengthOf } from '../../lib/utils'

export function TopicsCard() {
  const { topics, topicStats, activeDocument, noteReads, openPanel } = useApp()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return

    const update = () => {
      setOverflowing(element.scrollHeight > element.clientHeight + 1)
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [topics.length])

  return (
    <GlassPanel
      as="section"
      className="rail-card topics-card"
      aria-label="Topics"
      style={{ flex: '0 1 auto', minHeight: 0 }}
    >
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
        <div
          ref={scrollRef}
          className={`topics-scroll${overflowing ? ' is-overflow' : ''}`}
        >
          <ul className="topics-list">
            {topics.map((topic) => {
              const stat = topicStats.find((item) => item.topic_id === topic.id)
              const strength = strengthOf(stat)
              const read = Boolean(noteReads[topic.id])
              return (
                <li key={topic.id}>
                  <button
                    type="button"
                    className="topic-row"
                    onClick={() => openPanel('learn', { topicId: topic.id })}
                    title={`${topic.name} — ${strengthLabel(strength)}${read ? ' · Read' : ''}`}
                    aria-label={`Open study notes for ${topic.name} (${strengthLabel(strength)}${
                      read ? ', read' : ''
                    })`}
                  >
                    <span
                      className="topic-dot"
                      style={{ background: dotColor(strength) }}
                      aria-hidden="true"
                    />
                    <span className="topic-name">{topic.name}</span>
                    {read && (
                      <Check
                        size={13}
                        strokeWidth={2}
                        className="topic-read"
                        aria-label="Read"
                      />
                    )}
                    <ChevronRight
                      size={14}
                      strokeWidth={1.5}
                      className="topic-chev"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              )
            })}
          </ul>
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
