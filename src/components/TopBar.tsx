import { useEffect, useRef, useState } from 'react'
import { LogOut } from 'lucide-react'
import { useApp } from '../context/AppContext'

export function TopBar() {
  const { session, signOut } = useApp()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const handleClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [menuOpen])

  const email = session?.user.email ?? ''
  const initial = email.charAt(0).toUpperCase() || 'U'

  return (
    <header className="top-bar">
      <span className="wordmark select-none">AI Assistant</span>

      {session && (
        <div className="relative" ref={menuRef}>
          <button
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
              className="glass glass-menu absolute right-0 top-12 w-56 p-2"
              role="menu"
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
                  setMenuOpen(false)
                  void signOut()
                }}
              >
                <LogOut size={15} strokeWidth={1.5} />
                Sign out
              </button>
            </div>
          )}
        </div>
      )}
    </header>
  )
}
