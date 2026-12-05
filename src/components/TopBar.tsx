import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LogOut } from 'lucide-react'
import { useApp } from '../context/AppContext'

export function TopBar() {
  const { session, signOut } = useApp()
  const [open, setOpen] = useState(false)
  const [menuRect, setMenuRect] = useState<{ top: number; left: number; width: number } | null>(null)
  const avatarRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const handleSignOut = async () => {
    await signOut()
    setOpen(false)
  }

  // Measure the avatar and position the menu below it (runs before paint, so no flash).
  useLayoutEffect(() => {
    if (!open || !avatarRef.current) return
    const r = avatarRef.current.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const width = Math.min(220, Math.max(160, viewportWidth - 24))
    let left = r.right - width
    if (left < 12) left = 12
    if (left + width > viewportWidth - 12) left = viewportWidth - width - 12
    if (left < 12) left = 12
    setMenuRect({ top: r.bottom + 10, left, width })
  }, [open])

  // Reposition on window resize while open.
  useEffect(() => {
    if (!open) return
    const onResize = () => {
      if (!avatarRef.current) return
      const r = avatarRef.current.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const width = Math.min(220, Math.max(160, viewportWidth - 24))
      let left = r.right - width
      if (left < 12) left = 12
      if (left + width > viewportWidth - 12) left = viewportWidth - width - 12
      if (left < 12) left = 12
      setMenuRect({ top: r.bottom + 10, left, width })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  // Single outside-click / Esc handler, active only while open.
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (avatarRef.current && avatarRef.current.contains(target)) return
      if (menuRef.current && menuRef.current.contains(target)) return
      setOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        avatarRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  const email = session?.user.email ?? ''
  const initial = email.charAt(0).toUpperCase() || 'U'
  const menuId = 'account-menu'

  return (
    <>
      <header className="top-bar" aria-label="Account">
        <button
          ref={avatarRef}
          type="button"
          className="glass flex h-10 w-10 items-center justify-center rounded-full text-sm font-medium"
          style={{
            position: 'fixed',
            top: '18px',
            right: 'clamp(16px, 2.4vw, 34px)',
            zIndex: 70,
            pointerEvents: 'auto',
            borderRadius: 999,
          }}
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((current) => !current)}
        >
          {initial}
        </button>
      </header>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="glass top-bar-menu"
            role="menu"
            id={menuId}
            style={{
              position: 'fixed',
              zIndex: 90,
              pointerEvents: 'auto',
              ...(menuRect
                ? { top: menuRect.top, left: menuRect.left, width: menuRect.width }
                : { top: 0, left: 0, width: 220 }),
              background: 'rgba(12,18,32,0.78)',
              WebkitBackdropFilter: 'blur(14px)',
              backdropFilter: 'blur(14px)',
              animation: 'menu-in 140ms ease-out',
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
                void handleSignOut()
              }}
            >
              <LogOut size={15} strokeWidth={1.5} />
              Sign out
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
