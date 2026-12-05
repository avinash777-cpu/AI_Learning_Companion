import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LogOut } from 'lucide-react'
import { useApp } from '../context/AppContext'

export function TopBar() {
  const { session, signOut } = useApp()
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState<{
    top?: number
    left?: number
    bottom?: number
    right?: number
    width: number
    caret: { top?: number; bottom?: number; left?: number; right?: number; transform: string }
    animation: string
  } | null>(null)
  const [reduced, setReduced] = useState(false)
  const avatarRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const handleSignOut = async () => {
    await signOut()
    setOpen(false)
  }

  useEffect(() => {
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mql.matches)
    const handler = () => setReduced(mql.matches)
    mql.addEventListener('change', handler)
    return () => mql.removeEventListener('change', handler)
  }, [])

  const clampPopup = (left: number, width: number, viewportWidth: number) => {
    let clamped = left
    if (clamped < 12) clamped = 12
    if (clamped + width > viewportWidth - 12) clamped = viewportWidth - width - 12
    if (clamped < 12) clamped = 12
    return clamped
  }

  const computePlacement = () => {
    if (!avatarRef.current) return null
    const r = avatarRef.current.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const width = Math.min(232, Math.max(160, viewportWidth - 24))
    const openingUp = r.top > viewportHeight / 2
    const animation = reduced
      ? 'none'
      : `${openingUp ? 'menu-in-up' : 'menu-in-down'} 160ms ease-out`

    if (openingUp) {
      const left = clampPopup(r.left, width, viewportWidth)
      const bottom = viewportHeight - r.top + 10
      const caretLeft = Math.min(Math.max(8, (r.left + r.width / 2) - left), width - 8)
      return {
        bottom,
        left,
        width,
        caret: { bottom: -6, left: caretLeft, transform: 'translateX(-50%) rotate(45deg)' },
        animation,
      }
    }
    const left = clampPopup(r.right - width, width, viewportWidth)
    return {
      top: r.bottom + 10,
      left,
      width,
      caret: { top: -6, right: 20, transform: 'rotate(45deg)' },
      animation,
    }
  }

  // Measure the avatar and position the popup from its rect (runs before paint, so no flash).
  useLayoutEffect(() => {
    if (!open) return
    setMenu(computePlacement()!)
  }, [open, reduced])

  // Reposition on window resize while open.
  useEffect(() => {
    if (!open) return
    const onResize = () => setMenu(computePlacement()!)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, reduced])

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

  const menuStyle: React.CSSProperties = {
    position: 'fixed',
    zIndex: 90,
    pointerEvents: 'auto',
    ...(menu
      ? {
          ...(menu.top !== undefined ? { top: menu.top } : {}),
          ...(menu.left !== undefined ? { left: menu.left } : {}),
          ...(menu.bottom !== undefined ? { bottom: menu.bottom } : {}),
          ...(menu.right !== undefined ? { right: menu.right } : {}),
          width: menu.width,
        }
      : { top: 0, left: 0, width: 232 }),
    animation: menu ? menu.animation : 'none',
  }

  const caretStyle: React.CSSProperties = {
    ...(menu?.caret.top !== undefined ? { top: menu.caret.top } : {}),
    ...(menu?.caret.bottom !== undefined ? { bottom: menu.caret.bottom } : {}),
    ...(menu?.caret.left !== undefined ? { left: menu.caret.left } : {}),
    ...(menu?.caret.right !== undefined ? { right: menu.caret.right } : {}),
    transform: menu?.caret.transform ?? 'rotate(45deg)',
  }

  return (
    <>
      <header className="top-bar" aria-label="Account">
        <button
          ref={avatarRef}
          type="button"
          className="glass avatar-btn glass-radius-circle"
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
            className={`glass top-bar-menu glass-radius-22`}
            role="menu"
            id={menuId}
            style={menuStyle}
          >
            <div className="menu-caret" style={caretStyle} aria-hidden="true" />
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
