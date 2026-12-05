import { memo, useEffect, useRef } from 'react'
import { reportPerf } from '../lib/perf'

const SENSITIVITY = 1.5
const SMOOTHING = 0.30
const FEED_FORWARD = 0.2
const MAX_DPR = 1.5
const MAX_CANVAS_WIDTH = 1920
const LITE_CANVAS_WIDTH = 1440
const WINDOW_RADIUS = 20
const MAX_DECODED_BYTES = 230 * 1024 * 1024
const FALLBACK_FRAME_COUNT = 118
const FRAME_CONCURRENCY = 4
const DECODE_CONCURRENCY = 2
const HIGH_QUALITY_DELAY = 120
const LITE_FRAME_MS = 24
const LITE_RECOVER_MS = 3000
const TILT_Y_PX = 28
const TILT_SMOOTHING = 0.18
const TILT_X_FACTOR = 0.35
const TILT_ZOOM = 0.02
const TILT_ROTATE_DEG = 0.6

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function frameUrl(index: number, version: string) {
  const suffix = version ? `?v=${encodeURIComponent(version)}` : ''
  return `/frames/f_${String(index).padStart(3, '0')}.jpg${suffix}`
}

function isTextEntry(element: Element | null): boolean {
  if (!element) return false
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return true
  if (element instanceof HTMLElement && element.isContentEditable) return true
  return Boolean(element.closest('input, textarea, [contenteditable=""], [contenteditable="true"]'))
}

function requestIdle(callback: () => void) {
  const ric = (
    window as Window & {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number
    }
  ).requestIdleCallback
  if (ric) {
    ric(callback, { timeout: 300 })
  } else {
    window.setTimeout(callback, 24)
  }
}

interface BitmapEntry {
  bitmap: ImageBitmap
  bytes: number
}

/**
 * Canvas frame-sequence hero driven by pointer movement.
 *
 * Raw JPEG blobs stay cached so re-decoding is cheap; only a sliding window of
 * ImageBitmaps is kept decoded (hard-capped by estimated bytes). Pointer input
 * only accumulates deltas into refs, while a single rAF loop applies them,
 * feed-forwards 40% immediately, and eases the rest with a critically damped
 * lerp. Everything is local to the effect, so React never re-renders on motion.
 */
export const BackgroundVideo = memo(function BackgroundVideo() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!canvas || !video) return

    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
    if (!ctx) return

    ctx.imageSmoothingEnabled = true

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let cancelled = false
    let rafId: number | null = null
    let resizeRaf: number | null = null
    let highQualityTimer: ReturnType<typeof setTimeout> | null = null
    let lastTick = 0
    let mode: 'loading' | 'frames' | 'video' = 'loading'
    let count = 0
    let version = ''
    let loadedMax = 0
    let target = 0
    let current = 0
    let lastDrawn = -1
    let lastDrawnTiltX = 0
    let lastDrawnTiltY = 0
    let pendingDx = 0
    let prevX: number | null = null
    let pointerXNorm = 0
    let pointerYNorm = 0
    let tiltX = 0
    let tiltY = 0
    let lastWindowCenter = Number.NaN
    let direction = 1
    let decodedBytes = 0
    let quality: 'medium' | 'high' = 'high'
    let frameInFlight = 0
    let videoSeeking = false
    let lite = false
    let liteGoodSince = 0
    let perfStartedAt = performance.now()
    const frameDeltas: number[] = []
    const blobs: Array<Blob | null> = []
    const bitmaps = new Map<number, BitmapEntry>()
    const decodeInFlight = new Set<number>()
    const frameQueue: number[] = []

    const isVideoMode = () => mode === 'video'

    const publishPerf = (frameMs?: number) => {
      reportPerf({
        decodedBytes,
        bitmapCount: bitmaps.size,
        lite,
        ...(frameMs === undefined
          ? {}
          : { avgFrameMs: frameMs, fps: frameMs > 0 ? 1000 / frameMs : 0 }),
      })
    }

    const resizeCanvas = () => {
      const cap = lite ? LITE_CANVAS_WIDTH : MAX_CANVAS_WIDTH
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), MAX_DPR)
      const cssWidth = Math.max(1, window.innerWidth)
      const cssHeight = Math.max(1, window.innerHeight)
      const width = Math.max(1, Math.min(Math.round(cssWidth * dpr), cap))
      const scale = width / cssWidth
      const height = Math.max(1, Math.round(cssHeight * scale))

      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }

      ctx.imageSmoothingEnabled = true
    }

    const scheduleResize = () => {
      if (resizeRaf !== null) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null
        resizeCanvas()
        lastDrawn = -1
        drawFrame()
      })
    }

    const drawCover = (bitmap: ImageBitmap, alpha: number) => {
      if (!bitmap.width || !bitmap.height) return
      const coverScale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height)
      const pixelScale = canvas.width / Math.max(1, window.innerWidth)
      const tiltZoomBase = Math.max(
        (2 * TILT_Y_PX * pixelScale) / canvas.height,
        TILT_Y_PX / canvas.height,
      )
      const scale = coverScale * (1 + tiltZoomBase + Math.abs(tiltY) * TILT_ZOOM)
      const drawWidth = bitmap.width * scale
      const drawHeight = bitmap.height * scale
      const appliedTiltX = lite ? 0 : tiltX
      const offsetY = tiltY * TILT_Y_PX * pixelScale
      const offsetX = appliedTiltX * TILT_Y_PX * TILT_X_FACTOR * pixelScale
      const drawX = (canvas.width - drawWidth) / 2 + offsetX
      const drawY = (canvas.height - drawHeight) / 2 + offsetY
      const angle =
        appliedTiltX === 0 ? 0 : (appliedTiltX * TILT_ROTATE_DEG * Math.PI) / 180

      ctx.globalAlpha = alpha
      if (angle === 0) {
        ctx.drawImage(bitmap, drawX, drawY, drawWidth, drawHeight)
        return
      }

      const centerX = canvas.width / 2
      const centerY = canvas.height / 2
      ctx.save()
      ctx.translate(centerX, centerY)
      ctx.rotate(angle)
      ctx.translate(-centerX, -centerY)
      ctx.drawImage(bitmap, drawX, drawY, drawWidth, drawHeight)
      ctx.restore()
    }

    const nearestBitmap = (index: number) => {
      const exact = bitmaps.get(index)
      if (exact) return exact.bitmap
      for (let distance = 1; distance <= WINDOW_RADIUS; distance += 1) {
        const previous = bitmaps.get(index - distance)
        if (previous) return previous.bitmap
        const next = bitmaps.get(index + distance)
        if (next) return next.bitmap
      }
      return null
    }

    const closeBitmap = (index: number) => {
      const entry = bitmaps.get(index)
      if (!entry) return
      entry.bitmap.close()
      decodedBytes -= entry.bytes
      bitmaps.delete(index)
    }

    const trimBitmaps = (center: number) => {
      const keepCurrent = Math.floor(current)
      const keepNext = keepCurrent + 1

      for (const index of Array.from(bitmaps.keys())) {
        if (Math.abs(index - center) > WINDOW_RADIUS) closeBitmap(index)
      }

      while (decodedBytes > MAX_DECODED_BYTES && bitmaps.size > 2) {
        let farthest = -1
        let farthestDistance = -1
        for (const index of bitmaps.keys()) {
          if (index === keepCurrent || index === keepNext) continue
          const distance = Math.abs(index - center)
          if (distance > farthestDistance) {
            farthestDistance = distance
            farthest = index
          }
        }
        if (farthest < 0) break
        closeBitmap(farthest)
      }
    }

    const startDecode = (index: number) => {
      const blob = blobs[index]
      if (!blob || bitmaps.has(index) || decodeInFlight.has(index)) return
      if (decodeInFlight.size >= DECODE_CONCURRENCY) return

      decodeInFlight.add(index)
      createImageBitmap(blob)
        .then((bitmap) => {
          if (cancelled || mode !== 'frames') {
            bitmap.close()
            return
          }
          if (bitmaps.has(index)) {
            bitmap.close()
            return
          }
          const bytes = bitmap.width * bitmap.height * 4
          bitmaps.set(index, { bitmap, bytes })
          decodedBytes += bytes
          trimBitmaps(Math.round(current))
          if (Math.abs(index - Math.round(current)) <= 1) {
            lastDrawn = -1
            wake()
          }
          publishPerf()
        })
        .catch(() => {})
        .finally(() => {
          decodeInFlight.delete(index)
          if (!cancelled) pumpDecode()
        })
    }

    const pumpDecode = () => {
      if (cancelled || mode !== 'frames') return

      const center = Math.round(current)
      trimBitmaps(center)
      if (decodeInFlight.size >= DECODE_CONCURRENCY) return

      const stepped = direction >= 0 ? 1 : -1
      const candidates: number[] = []
      const seen = new Set<number>()
      const add = (index: number) => {
        if (index < 0 || index >= count || index > loadedMax) return
        if (blobs[index] === null || blobs[index] === undefined) return
        if (bitmaps.has(index) || decodeInFlight.has(index) || seen.has(index)) return
        seen.add(index)
        candidates.push(index)
      }

      add(center)
      for (let distance = 1; distance <= WINDOW_RADIUS; distance += 1) add(center + stepped * distance)
      for (let distance = 1; distance <= WINDOW_RADIUS; distance += 1) add(center - stepped * distance)

      for (const index of candidates) {
        if (decodeInFlight.size >= DECODE_CONCURRENCY) break
        startDecode(index)
      }
    }

    const drawFrame = () => {
      if (mode !== 'frames' || loadedMax < 0) return

      const position = clamp(current, 0, loadedMax)
      const index = Math.min(Math.floor(position), loadedMax)
      const fraction = position - index
      const first = nearestBitmap(index)
      if (!first) return

      const started = performance.now()
      ctx.imageSmoothingQuality = quality
      ctx.globalAlpha = 1
      drawCover(first, 1)

      const next = index + 1 <= loadedMax ? bitmaps.get(index + 1) : undefined
      const slow = Math.abs(target - current) < 1.5
      const fractionVisible = fraction >= 0.08 && fraction <= 0.92
      if (!lite && slow && fractionVisible && next) {
        drawCover(next.bitmap, fraction)
      }

      ctx.globalAlpha = 1
      lastDrawn = position
      lastDrawnTiltX = lite ? 0 : tiltX
      lastDrawnTiltY = tiltY
      reportPerf({ drawMs: performance.now() - started })
    }

    const scheduleHighQuality = () => {
      if (highQualityTimer !== null) return
      highQualityTimer = setTimeout(() => {
        highQualityTimer = null
        quality = 'high'
        lastDrawn = -1
        drawFrame()
      }, HIGH_QUALITY_DELAY)
    }

    const applyVideoTime = () => {
      if (mode !== 'video' || videoSeeking) return
      if (!Number.isFinite(video.duration) || video.duration <= 0) return
      if (count <= 1 || video.readyState < 1) return

      const time = (current / (count - 1)) * video.duration
      if (Math.abs(video.currentTime - time) < 0.02) return

      videoSeeking = true
      const onSeeked = () => {
        videoSeeking = false
        if (Math.abs(target - current) >= 0.001) wake()
      }
      video.addEventListener('seeked', onSeeked, { once: true })
      try {
        video.currentTime = time
      } catch {
        videoSeeking = false
      }
    }

    const applyGovernor = (delta: number) => {
      if (cancelled || performance.now() - perfStartedAt < 1500) return

      frameDeltas.push(delta)
      if (frameDeltas.length > 30) frameDeltas.shift()
      if (frameDeltas.length < 30) return

      const average = frameDeltas.reduce((sum, value) => sum + value, 0) / frameDeltas.length
      const now = performance.now()

      if (!lite && average > LITE_FRAME_MS) {
        lite = true
        liteGoodSince = 0
        document.documentElement.dataset.perf = 'lite'
        scheduleResize()
      } else if (lite && average < 20) {
        if (liteGoodSince === 0) {
          liteGoodSince = now
        } else if (now - liteGoodSince > LITE_RECOVER_MS) {
          lite = false
          liteGoodSince = 0
          delete document.documentElement.dataset.perf
          scheduleResize()
        }
      } else {
        liteGoodSince = 0
      }

      publishPerf(average)
    }

    const tick = (time: number) => {
      rafId = null
      if (cancelled || document.hidden) return

      const delta = lastTick ? Math.min(time - lastTick, 50) : 16.67
      lastTick = time
      let moving = false
      let tiltMoving = false

      if (pendingDx !== 0) {
        const frameDelta = (pendingDx / window.innerWidth) * count * SENSITIVITY
        pendingDx = 0
        if (frameDelta !== 0) direction = Math.sign(frameDelta)
        target = clamp(target + frameDelta, 0, loadedMax)
        current = clamp(current + frameDelta * FEED_FORWARD, 0, loadedMax)
        quality = 'medium'
        if (highQualityTimer !== null) {
          clearTimeout(highQualityTimer)
          highQualityTimer = null
        }
        moving = true
      }

      const difference = target - current
      if (Math.abs(difference) < 0.001) {
        current = target
      } else {
        const alpha = 1 - Math.pow(1 - SMOOTHING, delta / 16.67)
        current += difference * alpha
        moving = true
      }

      const tiltEnabled =
        mode === 'frames' && !prefersReducedMotion && !isTextEntry(document.activeElement)
      const tiltTargetY = tiltEnabled ? -pointerYNorm : 0
      const tiltTargetX = tiltEnabled && !lite ? pointerXNorm * TILT_X_FACTOR : 0
      const tiltAlpha = 1 - Math.pow(1 - TILT_SMOOTHING, delta / 16.67)
      const tiltDifferenceY = tiltTargetY - tiltY
      const tiltDifferenceX = tiltTargetX - tiltX

      if (Math.abs(tiltDifferenceY) < 0.001) {
        tiltY = tiltTargetY
      } else {
        tiltY += tiltDifferenceY * tiltAlpha
        tiltMoving = true
      }

      if (Math.abs(tiltDifferenceX) < 0.001) {
        tiltX = tiltTargetX
      } else {
        tiltX += tiltDifferenceX * tiltAlpha
        tiltMoving = true
      }

      const drawnTiltX = lite ? 0 : tiltX
      const tiltChanged =
        Math.abs(drawnTiltX - lastDrawnTiltX) > 0.001 ||
        Math.abs(tiltY - lastDrawnTiltY) > 0.001

      if (mode === 'frames') {
        const center = Math.round(current)
        if (center !== lastWindowCenter) {
          lastWindowCenter = center
          pumpDecode()
        }
        if (moving || tiltChanged || Math.abs(current - lastDrawn) > 0.001) {
          drawFrame()
        }
        if (
          !moving &&
          !tiltMoving &&
          quality === 'medium' &&
          Math.abs(target - current) < 0.001
        ) {
          scheduleHighQuality()
        }
      } else if (mode === 'video') {
        applyVideoTime()
      }

      applyGovernor(delta)

      if (moving || tiltMoving || Math.abs(target - current) >= 0.001) {
        rafId = requestAnimationFrame(tick)
      } else {
        lastTick = 0
      }
    }

    function wake() {
      if (cancelled || document.hidden) return
      if (rafId === null) {
        lastTick = 0
        rafId = requestAnimationFrame(tick)
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      if (prefersReducedMotion) return

      const targetElement = event.target instanceof Element ? event.target : null
      if (isTextEntry(document.activeElement) || isTextEntry(targetElement)) {
        pointerXNorm = 0
        pointerYNorm = 0
        prevX = event.clientX
        wake()
        return
      }

      pointerXNorm = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1
      pointerYNorm = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1

      if (prevX === null) {
        prevX = event.clientX
        wake()
        return
      }

      pendingDx += event.clientX - prevX
      prevX = event.clientX
      wake()
    }

    const onFocusChange = () => {
      if (isTextEntry(document.activeElement)) {
        pointerXNorm = 0
        pointerYNorm = 0
      }
      wake()
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafId = null
        }
      } else {
        wake()
      }
    }

    const activateVideoFallback = () => {
      if (cancelled) return
      mode = 'video'
      if (!Number.isFinite(count) || count < 1) count = FALLBACK_FRAME_COUNT
      loadedMax = count - 1
      current = 0
      target = 0
      lastDrawn = -1
      canvas.style.display = 'none'
      video.style.display = 'block'
      try {
        video.load()
        video.pause()
        video.currentTime = 0
      } catch {
        // The video will still render its first decodable frame.
      }

      for (const index of Array.from(bitmaps.keys())) closeBitmap(index)
      reportPerf({ decodedBytes: 0, bitmapCount: 0, lite })
      wake()
    }

    const updateLoadedMax = () => {
      let contiguous = 0
      while (contiguous < count && blobs[contiguous]) contiguous += 1
      loadedMax = Math.max(0, contiguous - 1)
      if (target > loadedMax) target = loadedMax
      if (current > loadedMax) current = loadedMax
    }

    const fetchBlob = async (index: number) => {
      const response = await fetch(frameUrl(index, version), { cache: 'force-cache' })
      if (!response.ok) throw new Error(`Frame ${index} failed`)
      return response.blob()
    }

    const pumpFrameQueue = () => {
      if (cancelled || mode === 'video') return

      const slots = FRAME_CONCURRENCY - frameInFlight
      for (let slot = 0; slot < slots && frameQueue.length > 0; slot += 1) {
        const index = frameQueue.shift()
        if (index === undefined) break
        frameInFlight += 1
        fetchBlob(index)
          .then((blob) => {
            if (cancelled || mode === 'video') return
            blobs[index] = blob
            updateLoadedMax()
            pumpDecode()
          })
          .catch(() => {})
          .finally(() => {
            frameInFlight -= 1
            if (!cancelled && mode !== 'video' && frameQueue.length > 0) {
              requestIdle(pumpFrameQueue)
            }
          })
      }

      if (!cancelled && !isVideoMode() && frameQueue.length > 0 && frameInFlight < FRAME_CONCURRENCY) {
        requestIdle(pumpFrameQueue)
      }
    }

    const loadFrames = async () => {
      if (typeof createImageBitmap !== 'function') {
        activateVideoFallback()
        return
      }

      let manifest: { count?: number; version?: string }
      try {
        const response = await fetch('/frames/manifest.json', { cache: 'no-store' })
        if (!response.ok) throw new Error('Manifest unavailable')
        manifest = await response.json()
      } catch {
        activateVideoFallback()
        return
      }

      const manifestCount = Number(manifest.count)
      if (!Number.isFinite(manifestCount) || manifestCount < 1) {
        activateVideoFallback()
        return
      }

      count = manifestCount
      version = typeof manifest.version === 'string' ? manifest.version : ''

      let firstBlob: Blob
      try {
        firstBlob = await fetchBlob(0)
      } catch {
        activateVideoFallback()
        return
      }

      let firstBitmap: ImageBitmap
      try {
        firstBitmap = await createImageBitmap(firstBlob)
      } catch {
        activateVideoFallback()
        return
      }

      if (cancelled) {
        firstBitmap.close()
        return
      }

      blobs[0] = firstBlob
      updateLoadedMax()
      const bytes = firstBitmap.width * firstBitmap.height * 4
      bitmaps.set(0, { bitmap: firstBitmap, bytes })
      decodedBytes += bytes
      mode = 'frames'
      resizeCanvas()
      drawFrame()
      publishPerf()

      if (prefersReducedMotion) return
      wake()

      for (let index = 1; index < count; index += 1) frameQueue.push(index)
      requestIdle(pumpFrameQueue)
    }

    publishPerf()
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('resize', scheduleResize)
    document.addEventListener('visibilitychange', onVisibilityChange)
    document.addEventListener('focusin', onFocusChange)
    document.addEventListener('focusout', onFocusChange)
    void loadFrames()

    return () => {
      cancelled = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf)
      if (highQualityTimer !== null) clearTimeout(highQualityTimer)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('resize', scheduleResize)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      document.removeEventListener('focusin', onFocusChange)
      document.removeEventListener('focusout', onFocusChange)
      for (const index of Array.from(bitmaps.keys())) closeBitmap(index)
      delete document.documentElement.dataset.perf
    }
  }, [])

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          pointerEvents: 'none',
        }}
      />
      <video
        ref={videoRef}
        src="/hero.mp4"
        muted
        playsInline
        preload="none"
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          objectPosition: 'center center',
          display: 'none',
          pointerEvents: 'none',
        }}
      />
    </>
  )
})
