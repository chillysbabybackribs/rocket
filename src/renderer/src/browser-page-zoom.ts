// Alt or Ctrl + wheel on the embedded browser page: same curve and easing as the chat transcript
// (transcript-zoom.ts), but the level is applied in main with Chromium page zoom. The animation runs
// here on requestAnimationFrame so each step paints before the next; main-process timers do not
// track what you see on screen.

import {
  easeZoom, wheelPixels, zoomTarget, ZOOM_MAX, ZOOM_MIN
} from '../../shared/zoom.ts'

const send = window.rocket.browser.send

let shown = 1
let target = 1
let pointer: { x: number; y: number } | null = null
let frame = 0
let last = 0

/** Main's saved level on sync or restore; skipped while a gesture is animating. */
export function setBrowserZoomLevel(factor: number): void {
  if (frame) return
  if (factor >= ZOOM_MIN && factor <= ZOOM_MAX) shown = target = factor
}

function step(now: number): void {
  const ms = last ? Math.min(now - last, 50) : 16
  last = now
  const from = shown
  shown = easeZoom(shown, target, ms)
  const point = pointer ?? { x: 400, y: 300 }
  send({ type: 'zoomFrame', factor: shown, from, x: point.x, y: point.y })
  if (shown !== target) {
    frame = requestAnimationFrame(step)
    return
  }
  frame = 0
  last = 0
  send({ type: 'zoomSettled' })
}

function start(): void {
  if (!frame && shown !== target) frame = requestAnimationFrame(step)
}

/** Wheel over the page (from main) or the tab strip and toolbar (from BrowserPanel). */
export function onBrowserWheel(deltaY: number, deltaMode: number, x: number, y: number): void {
  pointer = { x, y }
  target = zoomTarget(target, wheelPixels(deltaY, deltaMode))
  start()
}

/** Ctrl + 0: ease back to 100 % around the middle of the view. */
export function resetBrowserZoom(x: number, y: number): void {
  pointer = { x, y }
  target = 1
  start()
}
