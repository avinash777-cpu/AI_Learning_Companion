import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'

interface PanelErrorBoundaryProps {
  children: ReactNode
  side?: 'left' | 'right'
  title?: string
}

interface PanelErrorBoundaryState {
  hasError: boolean
  resetKey: number
}

/**
 * Isolates a single panel so a render crash shows a recoverable message inside the
 * panel instead of unmounting the whole app and blanking the screen.
 */
export class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, PanelErrorBoundaryState> {
  state: PanelErrorBoundaryState = { hasError: false, resetKey: 0 }

  static getDerivedStateFromError(): Partial<PanelErrorBoundaryState> {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[panel] render error', error, info.componentStack)
  }

  private retry = () => {
    this.setState((prev) => ({ hasError: false, resetKey: prev.resetKey + 1 }))
  }

  render() {
    if (this.state.hasError) {
      return (
        <section
          className="glass panel-host"
          data-side={this.props.side ?? 'right'}
          data-glass-panel
          aria-label={this.props.title ? `${this.props.title} error` : 'Panel error'}
        >
          <header className="panel-head">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle size={16} strokeWidth={1.5} style={{ color: 'var(--weak)' }} />
              <h2 className="panel-title truncate">Something went wrong</h2>
            </div>
          </header>
          <div className="panel-body flex flex-col items-start gap-3">
            <p className="text-sm leading-relaxed muted">
              This panel hit an unexpected error. The rest of the app is still working.
            </p>
            <button type="button" className="btn btn-primary" onClick={this.retry}>
              <RotateCcw size={14} strokeWidth={1.5} />
              Retry
            </button>
          </div>
        </section>
      )
    }
    return <div key={this.state.resetKey} className="contents">{this.props.children}</div>
  }
}
