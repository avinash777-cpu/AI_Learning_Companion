import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { X } from 'lucide-react'

export function PanelShell({
  title,
  icon: Icon,
  side,
  wide = false,
  flush = false,
  center = false,
  onClose,
  children,
  headerExtra,
}: {
  title: string
  icon?: LucideIcon
  side: 'left' | 'right'
  wide?: boolean
  flush?: boolean
  /** Large tile in the middle of the screen with a dimmed backdrop. */
  center?: boolean
  onClose: () => void
  children: ReactNode
  headerExtra?: ReactNode
}) {
  const tile = (
    <section
      className={`glass panel-host ${wide ? 'panel-wide' : ''} ${center ? 'panel-center' : ''}`.replace(/\s+/g, ' ').trim()}
      data-side={side}
      data-glass-panel
      aria-label={title}
    >
      <div className="sheet-handle md:hidden" aria-hidden="true" />
      <header className="panel-head">
        <div className="flex min-w-0 items-center gap-2">
          {Icon && <Icon size={16} strokeWidth={1.5} style={{ color: 'var(--amber)' }} />}
          <h2 className="panel-title truncate">{title}</h2>
        </div>
        <div className="flex items-center gap-2">
          {headerExtra}
          <button type="button" className="icon-btn" aria-label={`Close ${title}`} onClick={onClose}>
            <X size={15} strokeWidth={1.5} />
          </button>
        </div>
      </header>
      <div className={`panel-body ${flush ? 'panel-body-flush' : ''}`.trim()}>{children}</div>
    </section>
  )

  if (!center) return tile
  return (
    <>
      <div className="panel-backdrop" aria-hidden="true" onClick={onClose} />
      {tile}
    </>
  )
}
