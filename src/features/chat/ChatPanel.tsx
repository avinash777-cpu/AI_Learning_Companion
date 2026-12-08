import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { FileText, Loader2, MessageSquare, Send } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { supabase } from '../../lib/supabase'
import type { ChatMessage, Source } from '../../lib/types'
import { pageLabel } from '../../lib/types'
import { PanelShell } from '../../components/PanelShell'

export function ChatPanel() {
  const { userId, activeDocId, activeDocument, closePanel, addToast } = useApp()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [streaming, setStreaming] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [sources, setSources] = useState<Source[]>([])
  const [activeSource, setActiveSource] = useState<Source | null>(null)
  const streamRef = useRef('')
  const sourcesRef = useRef<Source[]>([])
  const finishedRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  const loadHistory = useCallback(async () => {
    if (!activeDocId) {
      setMessages([])
      return
    }
    setLoading(true)
    const { data, error } = await supabase
      .from('chat_messages')
      .select('*')
      .eq('document_id', activeDocId)
      .order('created_at', { ascending: true })
    if (error) addToast('error', error.message)
    else setMessages((data ?? []) as ChatMessage[])
    setLoading(false)
  }, [activeDocId, addToast])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, streamText, sources])

  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const send = async (event?: FormEvent) => {
    event?.preventDefault()
    const question = input.trim()
    if (!question || !activeDocId || streaming || !userId) return

    setInput('')
    setActiveSource(null)
    setSources([])
    sourcesRef.current = []
    setStreamText('')
    streamRef.current = ''
    finishedRef.current = false
    setStreaming(true)

    setMessages((current) => [
      ...current,
      {
        id: `temp-user-${Date.now()}`,
        user_id: userId,
        document_id: activeDocId,
        role: 'user',
        content: question,
        sources: null,
        created_at: new Date().toISOString(),
      },
    ])

    const controller = new AbortController()
    abortRef.current = controller

    const finish = (persisted: boolean) => {
      if (finishedRef.current) return
      finishedRef.current = true
      setStreaming(false)
      const text = streamRef.current
      if (text) {
        setMessages((current) => [
          ...current,
          {
            id: `temp-assistant-${Date.now()}`,
            user_id: userId,
            document_id: activeDocId,
            role: 'assistant',
            content: text,
            sources: sourcesRef.current,
            created_at: new Date().toISOString(),
          },
        ])
      }
      setStreamText('')
      if (persisted) setTimeout(() => void loadHistory(), 500)
    }

    try {
      await api.streamChat(
        { documentId: activeDocId, question },
        {
          onToken: (token) => {
            streamRef.current += token
            setStreamText(streamRef.current)
          },
          onSources: (nextSources) => {
            sourcesRef.current = nextSources
            setSources(nextSources)
          },
          onDone: () => finish(true),
          onError: (message) => {
            addToast('error', message)
            finish(false)
          },
        },
        controller.signal,
      )
    } catch (error) {
      addToast('error', (error as Error).message)
      finish(false)
    }
  }

  return (
    <PanelShell
      title="Ask"
      icon={MessageSquare}
      side="right"
      flush
      onClose={closePanel}
    >
      <div className="chat-scroll">
        {!activeDocId && (
          <p className="text-xs muted">Upload a PDF or PowerPoint (.pptx) to start asking questions.</p>
        )}

        {activeDocId && loading && (
          <p className="flex items-center gap-2 text-xs muted">
            <Loader2 size={13} strokeWidth={1.5} className="spin" /> Loading conversation…
          </p>
        )}

        {activeDocId && !loading && messages.length === 0 && !streaming && (
          <div className="text-xs muted">
            Ask anything about <span className="text-white">{activeDocument?.name}</span>. Answers
            cite the pages they come from.
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className="flex flex-col gap-1">
            <div
              className={`bubble ${message.role === 'user' ? 'bubble-user' : 'bubble-assistant'}`}
            >
              {message.content}
            </div>
            {message.role === 'assistant' && message.sources && message.sources.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {message.sources.map((source, index) => (
                  <button
                    key={`${message.id}-${index}`}
                    type="button"
                    className="source-chip"
                    onClick={() => setActiveSource(source)}
                    title={source.snippet}
                  >
                    <FileText size={10} strokeWidth={1.5} />
                    {source.documentName} · {pageLabel(source.documentName, source.page ?? null)}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}

        {streaming && (
          <div className="flex flex-col gap-1">
            <div className="bubble bubble-assistant">
              {streamText}
              <span className="caret" aria-hidden="true" />
            </div>
            {sources.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {sources.map((source, index) => (
                  <button
                    key={`stream-${index}`}
                    type="button"
                    className="source-chip"
                    onClick={() => setActiveSource(source)}
                  >
                    <FileText size={10} strokeWidth={1.5} />
                    {source.documentName} · {pageLabel(source.documentName, source.page ?? null)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {activeSource && (
          <div className="glass-soft p-2 text-[11px] leading-relaxed">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span style={{ color: 'var(--amber)' }}>
                {activeSource.documentName} · {pageLabel(activeSource.documentName, activeSource.page ?? null)}
              </span>
              <button
                type="button"
                className="muted hover:text-white"
                onClick={() => setActiveSource(null)}
                aria-label="Hide source snippet"
              >
                Close
              </button>
            </div>
            <p className="muted">{activeSource.snippet}</p>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <form className="mt-2 flex items-end gap-2" onSubmit={send}>
        <textarea
          className="field resize-none"
          style={{ height: 44, paddingTop: 12 }}
          rows={1}
          placeholder={activeDocId ? 'Ask a question…' : 'Upload a PDF or PowerPoint first'}
          value={input}
          disabled={!activeDocId || streaming}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void send()
            }
          }}
          aria-label="Your question"
        />
        <button
          type="submit"
          className="btn btn-primary"
          style={{ height: 44, width: 44, padding: 0 }}
          disabled={!activeDocId || streaming || !input.trim()}
          aria-label="Send question"
        >
          {streaming ? (
            <Loader2 size={16} strokeWidth={1.5} className="spin" />
          ) : (
            <Send size={16} strokeWidth={1.5} />
          )}
        </button>
      </form>
    </PanelShell>
  )
}
