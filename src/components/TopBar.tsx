import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LogOut } from 'lucide-react'
import { useApp } from '../context/AppContext'

export function TopBar() {
  const { session, signOut } = useApp()
  const [open, setOpen] = useState(false)
  const [menuRect, setMenuRect] = useState<{
    top: number
    left: number
    width: number
    caretRight: number
  } | null>(null)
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
    const width = Math.min(248, Math.max(160, viewportWidth - 24))
    let left = r.right - width
    if (left < 12) left = 12
    if (left + width > viewportWidth - 12) left = viewportWidth - width - 12
    if (left < 12) left = 12
    const popupRight = left + width
    const caretRight = popupRight - (r.left + r.width / 2)
    setMenuRect({ top: r.bottom + 10, left, width, caretRight })
  }, [open])

  // Reposition on window resize while open.
  useEffect(() => {
    if (!open) return
    const onResize = () => {
      if (!avatarRef.current) return
      const r = avatarRef.current.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const width = Math.min(248, Math.max(160, viewportWidth - 24))
      let left = r.right - width
      if (left < 12) left = 12
      if (left + width > viewportWidth - 12) left = viewportWidth - width - 12
      if (left < 12) left = 12
      const popupRight = left + width
      const caretRight = popupRight - (r.left + r.width / 2)
      setMenuRect({ top: r.bottom + 10, left, width, caretRight })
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
          className={`glass avatar-btn glass-radius-circle ${open ? 'open' : ''}`}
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
            className="glass top-bar-menu glass-radius-22"
            role="menu"
            id={menuId}
            style={{
              position: 'fixed',
              zIndex: 90,
              pointerEvents: 'auto',
              ...(menuRect
                ? { top: menuRect.top, left: menuRect.left, width: menuRect.width }
                : { top: 0, left: 0, width: 248 }),
              padding: 14,
            }}
          >
            <div className="menu-caret" aria-hidden="true" />
            <div className="menu-header">
              <div className="menu-avatar">{initial}</div>
              <div className="menu-meta">
                <div className="menu-label">Signed in as</div>
                <div className="menu-email" title={email}>
                  {email}
                </div>
              </div>
            </div>
            <hr className="menu-divider" aria-hidden="true" />
            <button
              type="button"
              role="menuitem"
              className="menu-signout"
              onClick={() => {
                void handleSignOut()
              }}
            >
              <LogOut size={15} strokeWidth={1.5} aria-hidden="true" />
              Sign out
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
