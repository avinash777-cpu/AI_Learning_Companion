import { useEffect } from 'react'
import { LayoutDashboard, ListChecks, Map, MessageSquare, Target } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useApp } from '../context/AppContext'
import type { PanelKey } from '../context/AppContext'
import { prefetchPanel, scheduleIdlePrefetchAll } from '../lib/panelLoaders'

const ITEMS: { key: Exclude<PanelKey, null>; label: string; icon: LucideIcon }[] = [
  { key: 'ask', label: 'Ask', icon: MessageSquare },
  { key: 'quiz', label: 'Quiz', icon: ListChecks },
  { key: 'gaps', label: 'Gaps', icon: Target },
  { key: 'roadmap', label: 'Roadmap', icon: Map },
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
]

export function Dock() {
  const { session, panel, openPanel, closePanel } = useApp()

  useEffect(() => {
    if (!session) return
    return scheduleIdlePrefetchAll()
  }, [session])

  if (!session) return null

  return (
    <nav className="glass dock" aria-label="Learning tools">
      {ITEMS.map((item) => {
        const Icon = item.icon
        const active = panel === item.key
        return (
          <button
            key={item.key}
            type="button"
            className="dock-btn"
            data-active={active}
            aria-label={item.label}
            aria-pressed={active}
            onPointerEnter={() => prefetchPanel(item.key)}
            onFocus={() => prefetchPanel(item.key)}
            onClick={() => (active ? closePanel() : openPanel(item.key))}
          >
            <Icon size={18} strokeWidth={1.5} />
            <span>{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
