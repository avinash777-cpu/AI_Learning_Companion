import { useCallback, useEffect, useRef, useState } from 'react'
import { LogOut } from 'lucide-react'
import { useApp } from '../context/AppContext'

export function TopBar() {
  const { session, signOut } = useApp()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const avatarRef = useRef<HTMLButtonElement>(null)

  const closeMenu = useCallback(() => {
    setMenuOpen(false)
    avatarRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const handleClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) closeMenu()
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [menuOpen, closeMenu])

  const reposition = useCallback(() => {
    const wrap = menuRef.current
    if (!wrap) return
    const dropdown = wrap.querySelector('[role="menu"]') as HTMLElement | null
    if (!dropdown) return
    const rect = wrap.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const width = Math.min(220, Math.max(160, viewportWidth - 24))

    dropdown.style.left = ''
    dropdown.style.right = ''
    dropdown.style.top = `${rect.bottom + 10}px`
    dropdown.style.width = `${width}px`
    dropdown.style.minWidth = ''

    let left = rect.right - width
    if (left < 12) left = 12
    if (left + width > viewportWidth - 12) left = viewportWidth - width - 12
    if (left < 12) left = 12
    dropdown.style.left = `${left}px`
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    reposition()
    window.addEventListener('resize', reposition)
    return () => window.removeEventListener('resize', reposition)
  }, [menuOpen, reposition])

  const email = session?.user.email ?? ''
  const initial = email.charAt(0).toUpperCase() || 'U'

  return (
    <header className="top-bar" aria-label="Account">
      <div
        className="top-bar-wrap"
        ref={menuRef}
        style={{
          position: 'absolute',
          top: '18px',
          right: 'clamp(16px, 2.4vw, 34px)',
          display: 'inline-block',
        }}
      >
        <button
          ref={avatarRef}
          type="button"
          className="glass flex h-10 w-10 items-center justify-center rounded-full text-sm font-medium"
          style={{ borderRadius: 999 }}
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {initial}
        </button>

        {menuOpen && (
          <div
            className="glass top-bar-menu"
            role="menu"
            style={{
              position: 'absolute',
              top: 'calc(100% + 10px)',
              right: 0,
              zIndex: 60,
              minWidth: 220,
              background: 'rgba(12,18,32,0.72)',
              WebkitBackdropFilter: 'blur(14px)',
              backdropFilter: 'blur(14px)',
            }}
          >
            <div className="truncate px-3 py-2 text-xs muted" title={email}>
              {email}
            </div>
            <hr className="divider" />
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors hover:bg-white/10"
              onClick={() => {
                closeMenu()
                void signOut()
              }}
            >
              <LogOut size={15} strokeWidth={1.5} />
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
