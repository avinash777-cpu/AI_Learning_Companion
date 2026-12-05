import { useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { AlertTriangle, Check, FileText, Loader2, Upload } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { supabase, uploadWithProgress } from '../../lib/supabase'
import type { DocumentRow } from '../../lib/types'
import { formatBytes } from '../../lib/utils'

const MAX_UPLOAD_MB = Number(import.meta.env.VITE_MAX_UPLOAD_MB ?? 1024) || 1024
const MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024

function statusMeta(doc: DocumentRow) {
  switch (doc.status) {
    case 'uploading':
      return { label: 'Uploading', color: 'var(--amber)' }
    case 'processing':
      return { label: 'Processing', color: 'var(--amber)' }
    case 'ready':
      return { label: 'Ready', color: 'var(--strong)' }
    case 'failed':
      return { label: 'Failed', color: 'var(--weak)' }
    default:
      return { label: doc.status, color: 'var(--text-dim)' }
  }
}

export function UploadCard() {
  const {
    userId,
    session,
    documents,
    activeDocId,
    setActiveDoc,
    refreshDocuments,
    refreshTopics,
    addToast,
  } = useApp()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)

  const updateDoc = async (id: string, patch: Partial<DocumentRow>) => {
    await supabase.from('documents').update(patch).eq('id', id)
  }

  const handleFile = async (file: File) => {
    if (!userId || !session) return
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      addToast('error', 'Only PDF files are supported.')
      return
    }
    if (file.size > MAX_BYTES) {
      addToast('error', `That PDF is larger than ${MAX_UPLOAD_MB} MB.`)
      return
    }

    const id = crypto.randomUUID()
    const path = `${userId}/${id}.pdf`
    setBusy(true)
    setProgress((current) => ({ ...current, [id]: 0 }))

    try {
      const { error: insertError } = await supabase.from('documents').insert({
        id,
        user_id: userId,
        name: file.name,
        storage_path: path,
        size_bytes: file.size,
        status: 'uploading',
      })
      if (insertError) throw insertError

      setActiveDoc(id)
      await refreshDocuments()

      await uploadWithProgress(path, file, session.access_token, (fraction) => {
        setProgress((current) => ({ ...current, [id]: fraction }))
      })

      await updateDoc(id, { status: 'processing' })
      await refreshDocuments()

      await api.processDocument(id)

      addToast('success', `${file.name} is ready.`)
      const rows = await refreshDocuments()
      const stillActive = rows.some((row) => row.id === id)
      if (stillActive) await refreshTopics(id)
    } catch (error) {
      const message = (error as Error).message || 'Could not process this PDF.'
      await updateDoc(id, { status: 'failed', error: message })
      await refreshDocuments()
      addToast('error', message)
    } finally {
      setProgress((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      setBusy(false)
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) void handleFile(file)
  }

  return (
    <GlassPanel as="section" className="rail-card" aria-label="Documents">
      <div className="flex items-center justify-between">
        <h2 className="panel-title">Documents</h2>
        <span className="tiny muted">{documents.length}</span>
      </div>

      <div
        role="button"
        tabIndex={0}
        aria-label="Upload a PDF"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            inputRef.current?.click()
          }
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className="mt-3 flex cursor-pointer flex-col items-center justify-center rounded-2xl px-3 py-5 text-center transition-colors"
        style={{
          border: `1px dashed ${dragging ? 'var(--amber)' : 'rgba(255,255,255,.24)'}`,
          background: dragging ? 'rgba(246,181,109,.08)' : 'rgba(255,255,255,.03)',
        }}
      >
        <Upload size={18} strokeWidth={1.5} style={{ color: 'var(--amber)' }} />
        <p className="mt-2 text-xs">Drop a PDF or click to browse</p>
        <p className="tiny muted mt-1">PDF only · up to {MAX_UPLOAD_MB} MB</p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void handleFile(file)
          event.target.value = ''
        }}
      />

      {documents.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {documents.map((doc) => {
            const meta = statusMeta(doc)
            const active = doc.id === activeDocId
            const uploadFraction = progress[doc.id]
            return (
              <li key={doc.id}>
                <button
                  type="button"
                  onClick={() => setActiveDoc(doc.id)}
                  aria-pressed={active}
                  className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left transition-colors hover:bg-white/10"
                  style={{
                    background: active ? 'rgba(255,255,255,.09)' : 'transparent',
                    border: `1px solid ${active ? 'rgba(255,255,255,.18)' : 'transparent'}`,
                  }}
                  title={doc.error ?? doc.name}
                >
                  <span className="shrink-0" style={{ color: meta.color }}>
                    {doc.status === 'processing' || doc.status === 'uploading' ? (
                      <Loader2 size={15} strokeWidth={1.5} className="spin" />
                    ) : doc.status === 'ready' ? (
                      <Check size={15} strokeWidth={1.5} />
                    ) : doc.status === 'failed' ? (
                      <AlertTriangle size={15} strokeWidth={1.5} />
                    ) : (
                      <FileText size={15} strokeWidth={1.5} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{doc.name}</span>
                    <span className="tiny muted">
                      {meta.label}
                      {doc.size_bytes ? ` · ${formatBytes(doc.size_bytes)}` : ''}
                    </span>
                    {uploadFraction !== undefined && (
                      <span className="progress-track mt-1 block">
                        <span
                          className="progress-fill block"
                          style={{ width: `${Math.round(uploadFraction * 100)}%` }}
                        />
                      </span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {busy && (
        <p className="tiny muted mt-2" aria-live="polite">
          Working on it…
        </p>
      )}
    </GlassPanel>
  )
}
