import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { AuthCard } from './components/AuthCard'
import { BackgroundVideo } from './components/BackgroundVideo'
import { CenterCaption } from './components/CenterCaption'
import { Dock } from './components/Dock'
import { PanelHost } from './components/PanelHost'
import { PerfOverlay } from './components/PerfOverlay'
import { TopBar } from './components/TopBar'
import { useApp } from './context/AppContext'
import { ProgressMini } from './features/dashboard/ProgressMini'
import { RoadmapCard } from './features/roadmap/RoadmapCard'
import { TopicsCard } from './features/topics/TopicsCard'
import { UploadCard } from './features/upload/UploadCard'

export default function App() {
  const { session, authLoading, panel, closePanel } = useApp()
  const [mobileDocsOpen, setMobileDocsOpen] = useState(false)

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePanel()
        setMobileDocsOpen(false)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [closePanel])

  return (
    <>
      <BackgroundVideo />
      <div className="vignette" aria-hidden="true" />
      <div className="center-stage" aria-hidden="true" />
      <TopBar />

      {session ? (
        <>
          <aside className="rail rail-left" aria-label="Workspace">
            <UploadCard />
            <TopicsCard />
          </aside>
          <aside className="rail rail-right" aria-label="Insights">
            <ProgressMini />
            <RoadmapCard />
          </aside>
          <CenterCaption />
          <Dock />
          <PanelHost />

          <button
            type="button"
            className="glass mobile-docs-trigger"
            aria-label="Open documents and topics"
            aria-expanded={mobileDocsOpen}
            onClick={() => setMobileDocsOpen(true)}
          >
            <FolderOpen size={16} strokeWidth={1.5} />
            <span>Docs</span>
          </button>

          {mobileDocsOpen && (
            <>
              <div
                className="mobile-sheet-backdrop"
                aria-hidden="true"
                onClick={() => setMobileDocsOpen(false)}
              />
              <div
                className="glass mobile-sheet"
                role="dialog"
                aria-modal="true"
                aria-label="Documents and topics"
              >
                <div className="flex items-center justify-between">
                  <h2 className="panel-title">Your library</h2>
                  <button
                    type="button"
                    className="icon-btn flex h-8 w-8 items-center justify-center"
                    aria-label="Close documents"
                    onClick={() => setMobileDocsOpen(false)}
                  >
                    <X size={15} strokeWidth={1.5} />
                  </button>
                </div>
                <UploadCard />
                <TopicsCard />
              </div>
            </>
          )}
        </>
      ) : (
        !authLoading && <AuthCard />
      )}

      {panel && <div className="sr-only" aria-live="polite">Panel open. Press Escape to close.</div>}
      <PerfOverlay />
    </>
  )
}
