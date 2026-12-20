import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, FileText, Loader2, Trash2, Upload, X } from 'lucide-react'
import { GlassPanel } from '../../components/GlassPanel'
import { useApp } from '../../context/AppContext'
import { api } from '../../lib/api'
import { supabase, uploadWithProgress } from '../../lib/supabase'
import type { DocumentRow } from '../../lib/types'
import { formatBytes } from '../../lib/utils'

const MAX_UPLOAD_MB = Number(import.meta.env.VITE_MAX_UPLOAD_MB ?? 50) || 50
const MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024
const UPLOAD_TIMEOUT_MS = 120_000

function isSupportedFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return (
    file.type === 'application/pdf' ||
    name.endsWith('.pdf') ||
    file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    name.endsWith('.pptx')
  )
}

function fileTypeLabel(file: File): 'pdf' | 'pptx' | 'unsupported' {
  const name = file.name.toLowerCase()
  if (name.endsWith('.pptx')) return 'pptx'
  if (name.endsWith('.pdf')) return 'pdf'
  return 'unsupported'
}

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
    deleteDocument,
  } = useApp()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [abortController, setAbortController] = useState<AbortController | null>(null)
  const [confirm, setConfirm] = useState<{
    doc: DocumentRow
    top: number
    left: number
  } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const confirmRef = useRef<HTMLDivElement>(null)
  const confirmRemoveRef = useRef<HTMLButtonElement>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const closeConfirm = (focusTrigger = true) => {
    setConfirm(null)
    if (focusTrigger) triggerRef.current?.focus()
  }

  useEffect(() => {
    if (!confirm) return
    confirmRemoveRef.current?.focus()

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (confirmRef.current?.contains(target)) return
      if (triggerRef.current?.contains(target)) return
      setConfirm(null)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeConfirm()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKey)
    }
  }, [confirm])

  useLayoutEffect(() => {
    if (!confirm) return
    const onResize = () => setConfirm(null)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [confirm])

  const openConfirm = (doc: DocumentRow, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect()
    const width = 268
    const estimatedHeight = 150
    const left = Math.min(
      Math.max(12, rect.right - width),
      window.innerWidth - width - 12,
    )
    let top = rect.bottom + 8
    if (top + estimatedHeight > window.innerHeight - 12) {
      top = Math.max(12, rect.top - estimatedHeight - 8)
    }
    triggerRef.current = button
    setConfirm({ doc, top, left })
  }

  const confirmRemove = async () => {
    if (!confirm || deleting) return
    setDeleting(true)
    try {
      await deleteDocument(confirm.doc.id)
      setConfirm(null)
    } catch (error) {
      addToast('error', (error as Error).message || 'Could not remove this document.')
    } finally {
      setDeleting(false)
    }
  }

  const updateDoc = async (id: string, patch: Partial<DocumentRow>) => {
    await supabase.from('documents').update(patch).eq('id', id)
  }

  const cancelUpload = () => {
    abortController?.abort()
    setAbortController(null)
    setBusy(false)
    setProgress({})
  }

  const handleFile = async (file: File) => {
    if (!userId || !session) return
    if (!isSupportedFile(file)) {
      addToast('error', 'Unsupported file. Upload a PDF or PowerPoint (.pptx).')
      return
    }
    if (file.size > MAX_BYTES) {
      addToast('error', `This file is larger than ${MAX_UPLOAD_MB} MB. Please upload a smaller file.`)
      return
    }

    const id = crypto.randomUUID()
    const ext = fileTypeLabel(file) === 'pptx' ? '.pptx' : '.pdf'
    const path = `${userId}/${id}${ext}`
    setBusy(true)
    setProgress((current) => ({ ...current, [id]: 0 }))

    const controller = new AbortController()
    setAbortController(controller)

    const timeoutId = setTimeout(() => {
      controller.abort()
    }, UPLOAD_TIMEOUT_MS)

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

      await uploadWithProgress(
        path,
        file,
        session.access_token,
        (fraction) => {
          setProgress((current) => ({ ...current, [id]: fraction }))
        },
        controller.signal,
      )

      clearTimeout(timeoutId)

      await updateDoc(id, { status: 'processing' })
      await refreshDocuments()

      await api.processDocument(id)

      addToast('success', `${file.name} is ready.`)
      const rows = await refreshDocuments()
      const stillActive = rows.some((row) => row.id === id)
      if (stillActive) await refreshTopics(id)
    } catch (error) {
      clearTimeout(timeoutId)
      const errorName = (error as Error).name
      if (errorName === 'AbortError') {
        await updateDoc(id, { status: 'failed', error: 'Upload was cancelled or timed out.' })
        await refreshDocuments()
        addToast('error', 'Upload timed out. Please try a smaller file or check your connection.')
      } else if (errorName === 'TimeoutError') {
        // The server may still be working (e.g. waking from a cold start), so
        // don't mark the document failed; just refresh its status.
        await refreshDocuments()
        addToast(
          'error',
          'Processing is taking longer than expected. The server may still be working, so check again in a minute.',
        )
      } else {
        const message = (error as Error).message || 'Could not process this file.'
        await updateDoc(id, { status: 'failed', error: message })
        await refreshDocuments()
        addToast('error', message)
      }
    } finally {
      setAbortController(null)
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
      <div className="rail-card-head">
        <h2 className="panel-title">Documents</h2>
        <span className="tiny muted">{documents.length}</span>
      </div>

      <div className="rail-card-body">
        <div
          role="button"
          tabIndex={0}
          aria-label="Upload a PDF or PowerPoint"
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
          className="upload-dropzone mt-3 flex cursor-pointer flex-col items-center justify-center rounded-2xl px-3 py-5 text-center transition-colors"
          style={{
            border: `1px dashed ${dragging ? 'var(--amber)' : 'rgba(255,255,255,.24)'}`,
            background: dragging ? 'rgba(246,181,109,.08)' : 'rgba(255,255,255,.03)',
          }}
        >
          <Upload size={18} strokeWidth={1.5} style={{ color: 'var(--amber)' }} />
          <p className="mt-2 text-xs">Drop a PDF or PowerPoint (.pptx) or click to browse</p>
          <p className="upload-dropzone-subtitle tiny muted mt-1">PDF or PowerPoint (.pptx) · up to {MAX_UPLOAD_MB} MB</p>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void handleFile(file)
            event.target.value = ''
          }}
        />

        {documents.length > 0 && (
          <ul className="documents-list flex flex-col">
          {documents.map((doc) => {
            const meta = statusMeta(doc)
            const active = doc.id === activeDocId
            const uploadFraction = progress[doc.id]
            return (
              <li key={doc.id}>
                <div
                  className="doc-row"
                  style={{
                    background: active ? 'rgba(255,255,255,.09)' : 'transparent',
                    border: `1px solid ${active ? 'rgba(255,255,255,.18)' : 'transparent'}`,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setActiveDoc(doc.id)}
                    aria-pressed={active}
                    className="doc-select"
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
                  <button
                    type="button"
                    className="doc-remove"
                    aria-label={`Remove ${doc.name}`}
                    title={`Remove ${doc.name}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      openConfirm(doc, event.currentTarget)
                    }}
                  >
                    <Trash2 size={14} strokeWidth={1.5} />
                  </button>
                </div>
              </li>
            )
          })}
          </ul>
      )}

      {busy && abortController && (
        <div className="mt-2 flex items-center gap-2">
          <p className="tiny muted" aria-live="polite">
            Uploading… {Math.round(Date.now() % 1000) / 10}s
          </p>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={cancelUpload}
            aria-label="Cancel upload"
          >
            <X size={12} strokeWidth={1.5} />
            Cancel
          </button>
        </div>
      )}

      {busy && !abortController && (
        <p className="tiny muted mt-2" aria-live="polite">
          Working on it…
        </p>
      )}
      </div>

      {confirm &&
        createPortal(
          <div
            ref={confirmRef}
            className="glass doc-confirm"
            role="dialog"
            aria-modal="false"
            aria-label={`Remove ${confirm.doc.name}`}
            style={{ top: confirm.top, left: confirm.left, width: 268 }}
          >
            <p className="text-xs leading-relaxed">
              Remove <strong className="doc-confirm-name">{confirm.doc.name}</strong>? This
              deletes its topics, notes and quiz history for this file.
            </p>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => closeConfirm()}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                ref={confirmRemoveRef}
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => void confirmRemove()}
                disabled={deleting}
              >
                {deleting ? <Loader2 size={13} strokeWidth={1.5} className="spin" /> : null}
                Remove
              </button>
            </div>
          </div>,
          document.body,
        )}
    </GlassPanel>
  )
}
