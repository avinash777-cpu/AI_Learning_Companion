import { useMemo } from 'react'
import { useApp } from '../context/AppContext'
import { useTypewriter } from '../hooks/useTypewriter'
import { strengthOf } from '../lib/utils'

export function CenterCaption() {
  const { configured, session, documents, activeDocument, topics, topicStats } = useApp()

  const text = useMemo(() => {
    if (!configured) return 'Add your Supabase keys to connect.'
    if (!session) return 'Sign in to start learning.'
    if (documents.length === 0) return 'Upload a PDF or PowerPoint (.pptx) to begin'
    if (documents.some((doc) => doc.status === 'processing')) return 'Reading your notes…'
    if (!activeDocument) return 'Select a document to continue.'
    if (activeDocument.status === 'failed') {
      return activeDocument.error?.trim() || 'That file could not be read. Try another.'
    }
    if (activeDocument.status === 'uploading') return 'Uploading your document…'

    const assessed: { stat: (typeof topicStats)[number]; topic: (typeof topics)[number] }[] = []
    for (const stat of topicStats) {
      if (stat.questions_answered < 3) continue
      const topic = topics.find((item) => item.id === stat.topic_id)
      if (topic) assessed.push({ stat, topic })
    }

    if (assessed.length === 0) return `Ask anything about ${activeDocument.name}.`

    const sorted = [...assessed].sort((a, b) => a.stat.accuracy - b.stat.accuracy)
    const weakest = sorted[0]
    const strongest = sorted[sorted.length - 1]

    if (strongest && weakest && strongest.topic.id !== weakest.topic.id && strengthOf(strongest.stat) === 'strong') {
      return `You're strongest in ${strongest.topic.name}. Let's work on ${weakest.topic.name}.`
    }
    if (weakest && strengthOf(weakest.stat) === 'weak') {
      return `Let's work on ${weakest.topic.name}.`
    }
    return `Ask anything about ${activeDocument.name}.`
  }, [configured, session, documents, activeDocument, topics, topicStats])

  const { displayed, done } = useTypewriter(text, 26, 150)

  return (
    <>
      <p className="center-caption" aria-hidden="true">
        {displayed}
        {!done && <span className="caret" aria-hidden="true" />}
      </p>
      <p className="sr-only" role="status" aria-live="polite">
        {text}
      </p>
    </>
  )
}
