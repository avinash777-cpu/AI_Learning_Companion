import { useEffect, useState } from 'react'
import { perfEnabled, perfState } from '../lib/perf'

function mb(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function PerfOverlay() {
  const [snapshot, setSnapshot] = useState(() => ({ ...perfState }))

  useEffect(() => {
    if (!perfEnabled()) return
    const interval = setInterval(() => setSnapshot({ ...perfState }), 250)
    return () => clearInterval(interval)
  }, [])

  if (!perfEnabled()) return null

  return (
    <div className="perf-overlay" role="status" aria-live="off">
      <span>FPS {snapshot.fps.toFixed(0)}</span>
      <span>Frame {snapshot.avgFrameMs.toFixed(1)} ms</span>
      <span>Draw {snapshot.drawMs.toFixed(1)} ms</span>
      <span>Decoded {mb(snapshot.decodedBytes)}</span>
      <span>Bitmaps {snapshot.bitmapCount}</span>
      <span data-lite={snapshot.lite}>{snapshot.lite ? 'LITE' : 'FULL'}</span>
    </div>
  )
}
