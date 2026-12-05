import { AlertTriangle, Check, Info, X } from 'lucide-react'
import type { ToastItem } from '../context/AppContext'

export function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
}) {
  if (toasts.length === 0) return null

  return (
    <div className="toast-wrap" role="region" aria-label="Notifications">
      {toasts.map((toast) => {
        const Icon = toast.type === 'error' ? AlertTriangle : toast.type === 'success' ? Check : Info
        return (
          <div
            key={toast.id}
            className={`glass toast ${
              toast.type === 'error'
                ? 'toast-error'
                : toast.type === 'success'
                  ? 'toast-success'
                  : ''
            }`}
            role={toast.type === 'error' ? 'alert' : 'status'}
          >
            <Icon size={16} strokeWidth={1.5} className="mt-[1px] shrink-0" />
            <span className="flex-1">{toast.message}</span>
            <button
              type="button"
              className="shrink-0 opacity-60 transition-opacity hover:opacity-100"
              aria-label="Dismiss notification"
              onClick={() => onDismiss(toast.id)}
            >
              <X size={14} strokeWidth={1.5} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
