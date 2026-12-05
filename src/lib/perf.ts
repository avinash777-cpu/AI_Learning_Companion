export interface PerfSnapshot {
  fps: number
  avgFrameMs: number
  decodedBytes: number
  bitmapCount: number
  lite: boolean
  drawMs: number
}

export const perfState: PerfSnapshot = {
  fps: 0,
  avgFrameMs: 0,
  decodedBytes: 0,
  bitmapCount: 0,
  lite: false,
  drawMs: 0,
}

export function reportPerf(patch: Partial<PerfSnapshot>) {
  Object.assign(perfState, patch)
}

export function perfEnabled() {
  if (typeof window === 'undefined') return false
  return new URLSearchParams(window.location.search).has('perf')
}

if (typeof window !== 'undefined' && perfEnabled()) {
  ;(window as unknown as { __AI_PERF__?: PerfSnapshot }).__AI_PERF__ = perfState
}
