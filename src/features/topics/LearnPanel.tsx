import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCheck,
  ChevronRight,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react'
import { LevelBadge } from '../../components/LevelBadge'
import { PanelShell } from '../../components/PanelShell'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { openDocumentPage } from '../../lib/document'
import type { TopicNote } from '../../lib/types'
import { pageLabel } from '../../lib/types'

function NotesSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Generating notes">
      <div className="flex items-center gap-2 text-xs muted">
        <Loader2 size={16} strokeWidth={1.5} className="spin" style={{ color: 'var(--amber)' }} />
        Generating notes from your document…
      </div>
      <div className="skeleton skeleton-title" />
      <div className="skeleton" />
      <div className="skeleton skeleton-short" />
      <div className="skeleton skeleton-block" />
      <div className="skeleton skeleton-block" />
    </div>
  )
}

export function LearnPanel() {
  const {
    activeDocId,
    activeDocument,
    learnTopicId,
    topics,
    topicLevels,
    openPanel,
    closePanel,
    addToast,
    refreshNotesMeta,
  } = useApp()

  const topic = topics.find((item) => item.id === learnTopicId) ?? null
  const topicId = topic?.id ?? null
  const topicLevel = topicLevels.find((item) => item.topicId === topicId) ?? null

  const [note, setNote] = useState<TopicNote | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [simple, setSimple] = useState(false)
  const [marking, setMarking] = useState(false)
  const runId = useRef(0)

  const load = useCallback(
    async (refresh: boolean, useSimple: boolean) => {
      if (!topicId) return
      const id = ++runId.current
      setLoading(true)
      setError(null)
      try {
        const { notes } = await api.generateTopicNotes(topicId, refresh, useSimple)
        if (id === runId.current) setNote(notes)
      } catch (err) {
        if (id === runId.current) {
          setError((err as Error).message || 'We could not generate notes. Please retry.')
        }
      } finally {
        if (id === runId.current) setLoading(false)
      }
    },
    [topicId],
  )

  useEffect(() => {
    setNote(null)
    setError(null)
    setSimple(false)
    void load(false, false)
    return () => {
      runId.current += 1
    }
  }, [load])

  const toggleSimple = useCallback(() => {
    const next = !simple
    setSimple(next)
    setNote(null)
    void load(false, next)
  }, [simple, load])

  const markRead = useCallback(async () => {
    if (!topicId || note?.read_at) return
    setMarking(true)
    try {
      const { read_at } = await api.markTopicNotesRead(topicId)
      setNote((current) => (current ? { ...current, read_at } : current))
      await refreshNotesMeta(activeDocId)
      addToast('success', 'Marked as read.')
    } catch (err) {
      addToast('error', (err as Error).message)
    } finally {
      setMarking(false)
    }
  }, [topicId, note?.read_at, refreshNotesMeta, activeDocId, addToast])

  const takeQuiz = useCallback(async () => {
    if (!topicId) return
    setMarking(true)
    try {
      if (!note?.read_at) {
        await api.markTopicNotesRead(topicId)
        await refreshNotesMeta(activeDocId)
      }
    } catch {
      // Opening the quiz is more important than the read marker.
    } finally {
      setMarking(false)
      openPanel('quiz', { topicId })
    }
  }, [topicId, note?.read_at, refreshNotesMeta, activeDocId, openPanel])

  const content = note?.content
  const label = (page: number) => pageLabel(activeDocument?.name, page)

  return (
    <PanelShell
      title={topic?.name ?? 'Study notes'}
      icon={BookOpen}
      side="left"
      center onClose={closePanel}
    >
      {!topic ? (
        <p className="text-xs muted">This topic is no longer available.</p>
      ) : loading && !content ? (
        <NotesSkeleton />
      ) : error && !content ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--weak)' }}>
            <AlertTriangle size={14} strokeWidth={1.5} className="mt-[1px] shrink-0" />
            {error}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void load(false, simple)}>
            <RefreshCw size={14} strokeWidth={1.5} />
            Retry
          </button>
        </div>
      ) : content ? (
        <div className="flex flex-col gap-5">
          <div className="learn-meta">
            <p className="learn-ai-note">AI-generated from your document</p>
            {topicLevel && (
              <span className="learn-level">
                <LevelBadge level={topicLevel.level} trend={topicLevel.trend} showLabel />
                {topicLevel.level === 1 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={toggleSimple}
                    disabled={loading}
                    aria-pressed={simple}
                  >
                    {loading ? (
                      <Loader2 size={13} strokeWidth={1.5} className="spin" />
                    ) : (
                      <Sparkles size={13} strokeWidth={1.5} />
                    )}
                    {simple ? 'Show standard notes' : 'Explain simpler'}
                  </button>
                )}
              </span>
            )}
          </div>

          {simple && (
            <p className="learn-simple-badge">Simplified explanation · Foundation level</p>
          )}

          <section className="learn-block">
            <h3 className="learn-heading">Overview</h3>
            <p className="text-xs leading-relaxed">{content.overview}</p>
          </section>

          {content.key_points.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Key points</h3>
              <ul className="learn-list">
                {content.key_points.map((point, index) => (
                  <li key={index}>{point}</li>
                ))}
              </ul>
            </section>
          )}

          {content.sections.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Sections</h3>
              <div className="flex flex-col gap-2.5">
                {content.sections.map((section, index) => (
                  <div key={index} className="learn-section">
                    <h4 className="text-xs font-medium">{section.heading}</h4>
                    <p className="mt-1 text-[11px] leading-relaxed muted">{section.body}</p>
                    <button
                      type="button"
                      className="source-chip mt-2"
                      onClick={() =>
                        void openDocumentPage(activeDocument?.storage_path, section.source_page)
                      }
                    >
                      <ChevronRight size={10} strokeWidth={1.5} />
                      {label(section.source_page)}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {content.definitions.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Definitions</h3>
              <dl className="flex flex-col gap-2">
                {content.definitions.map((definition, index) => (
                  <div key={index}>
                    <dt className="text-xs font-medium">{definition.term}</dt>
                    <dd className="text-[11px] leading-relaxed muted">{definition.meaning}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {content.examples.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Examples</h3>
              <ul className="learn-list">
                {content.examples.map((example, index) => (
                  <li key={index}>{example}</li>
                ))}
              </ul>
            </section>
          )}

          {content.common_mistakes.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Common mistakes</h3>
              <ul className="learn-list learn-list-warn">
                {content.common_mistakes.map((mistake, index) => (
                  <li key={index}>{mistake}</li>
                ))}
              </ul>
            </section>
          )}

          {content.quick_recap.length > 0 && (
            <section className="learn-block">
              <h3 className="learn-heading">Quick recap</h3>
              <ul className="learn-list">
                {content.quick_recap.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          <div className="learn-actions">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void load(true, simple)}
                disabled={loading || marking}
              >
                {loading ? (
                  <Loader2 size={13} strokeWidth={1.5} className="spin" />
                ) : (
                  <RefreshCw size={13} strokeWidth={1.5} />
                )}
                Regenerate notes
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void markRead()}
                disabled={marking || Boolean(note?.read_at)}
              >
                {note?.read_at ? (
                  <CheckCheck size={13} strokeWidth={1.5} style={{ color: 'var(--strong)' }} />
                ) : (
                  <Check size={13} strokeWidth={1.5} />
                )}
                {note?.read_at ? 'Read' : 'Mark as read'}
              </button>
            </div>
            <button
              type="button"
              className="btn btn-primary w-full"
              onClick={() => void takeQuiz()}
              disabled={marking}
            >
              I&apos;ve read this, take the quiz
              <ArrowRight size={15} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              className="btn btn-ghost w-full"
              onClick={() => openPanel('review', { topicId })}
            >
              Flashcards for this topic
            </button>
          </div>
        </div>
      ) : (
        <p className="text-xs muted">No notes available.</p>
      )}
    </PanelShell>
  )
}
