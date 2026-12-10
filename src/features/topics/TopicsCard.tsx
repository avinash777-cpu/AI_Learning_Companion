import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronRight } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { LevelBadge, LEVEL_LABELS } from '../../components/LevelBadge'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { dotColor, strengthLabel, strengthOf } from '../../lib/utils'

export function TopicsCard() {
  const {
    topics,
    topicStats,
    topicLevels,
    misconceptions,
    activeDocument,
    noteReads,
    openPanel,
  } = useApp()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [dueByTopic, setDueByTopic] = useState<Record<string, number>>({})
  const [newByTopic, setNewByTopic] = useState<Record<string, number>>({})

  const loadDueCounts = useCallback(async () => {
    try {
      const { due } = await api.getReviewsDue(100)
      const counts: Record<string, number> = {}
      for (const item of due) counts[item.topicId] = (counts[item.topicId] ?? 0) + 1
      setDueByTopic(counts)
    } catch {
      // Due counts are a bonus; silence failures so they never surface a toast.
    }
  }, [])

  const loadNewCounts = useCallback(async () => {
    try {
      const { newCards } = await api.getReviewsNew(100)
      const counts: Record<string, number> = {}
      for (const item of (newCards ?? [])) {
        const topicId = (item as { topicId?: string }).topicId
        if (topicId) counts[topicId] = (counts[topicId] ?? 0) + 1
      }
      setNewByTopic(counts)
    } catch {
      // New card counts are a bonus; silence failures.
    }
  }, [])

  useEffect(() => {
    void loadDueCounts()
    void loadNewCounts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
              const level = topicLevels.find((item) => item.topicId === topic.id)
              const read = Boolean(noteReads[topic.id])
              const gapCount = misconceptions.filter(
                (item) =>
                  item.topicId === topic.id &&
                  (item.status === 'open' || item.status === 'persisting'),
              ).length
              const gapLabel =
                gapCount > 0
                  ? `, ${gapCount} misconception${gapCount === 1 ? '' : 's'} to clear`
                  : ''
              return (
                <li key={topic.id}>
                  <button
                    type="button"
                    className="topic-row"
                    onClick={() => openPanel('learn', { topicId: topic.id })}
                    title={`${topic.name} — ${strengthLabel(strength)}${
                      level ? ` · ${LEVEL_LABELS[level.level]} level` : ''
                    }${read ? ' · Read' : ''}${
                      gapCount > 0
                        ? ` · ${gapCount} misconception${gapCount === 1 ? '' : 's'} to clear`
                        : ''
                    }`}
                    aria-label={`Open study notes for ${topic.name} (${strengthLabel(strength)}${
                      level ? `, ${LEVEL_LABELS[level.level]} level` : ''
                    }${read ? ', read' : ''}${gapLabel})`}
                  >
                    <span
                      className="topic-dot"
                      style={{ background: dotColor(strength) }}
                      aria-hidden="true"
                    />
                    <span className="topic-name">{topic.name}</span>
                    {level && (
                      <LevelBadge
                        level={level.level}
                        trend={level.trend}
                        className="topic-level"
                      />
                    )}
                    {read && (
                      <Check
                        size={13}
                        strokeWidth={2}
                        className="topic-read"
                        aria-label="Read"
                      />
                    )}
                    {gapCount > 0 && (
                      <span
                        className="topic-mis"
                        title={`${gapCount} misconception${gapCount === 1 ? '' : 's'} to clear`}
                        aria-hidden="true"
                      >
                        <AlertCircle size={12} strokeWidth={1.75} />
                        <span className="topic-mis-count">{gapCount}</span>
                      </span>
                    )}
                    {dueByTopic[topic.id] && (
                      <span
                        className="topic-due"
                        title={`${dueByTopic[topic.id]} review${dueByTopic[topic.id] === 1 ? '' : 's'} due`}
                        aria-label={`${dueByTopic[topic.id]} review${dueByTopic[topic.id] === 1 ? '' : 's'} due`}
                      >
                        <span className="topic-due-count">{dueByTopic[topic.id]}</span>
                      </span>
                    )}
                    {newByTopic[topic.id] && (
                      <span
                        className="topic-new"
                        title={`${newByTopic[topic.id]} new card${newByTopic[topic.id] === 1 ? '' : 's'}`}
                        aria-label={`${newByTopic[topic.id]} new card${newByTopic[topic.id] === 1 ? '' : 's'}`}
                      >
                        <span className="topic-new-count">{newByTopic[topic.id]}</span>
                      </span>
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
