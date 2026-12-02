import type { BrowserWindow, MouseWheelInputEvent, WebContents } from 'electron'
import { wheelZoomModifiers, ZOOM_KEYBOARD_NOTCH, ZOOM_MAX, ZOOM_MIN } from '../shared/zoom.ts'

// Page zoom is animated in the renderer (browser-page-zoom.ts) on rAF; main applies each frame and
// keeps scroll anchored under the pointer. Wheel events on the native page are forwarded to the
// renderer; toolbar wheels already go there through BrowserPanel.

type Point = { x: number; y: number }
type ScrollFix = { point: Point; to: number }
type ScrollFixState = { fixed: number; pending: ScrollFix | null; running: boolean }

export class BrowserZoom {
  private shown = 1
  private readonly attached = new WeakSet<WebContents>()
  private readonly lastPoint = new WeakMap<WebContents, Point>()
  private readonly scrollFixes = new WeakMap<WebContents, ScrollFixState>()
  /** When before-mouse-event handled a wheel, ignore the matching zoom-changed. */
  private wheelAt = 0

  constructor(
    private readonly window: BrowserWindow,
    private readonly saved: () => void
  ) {}

  restore(raw: unknown): void {
    const factor = Number(raw)
    if (factor >= ZOOM_MIN && factor <= ZOOM_MAX) this.shown = factor
  }

  factor(): number {
    return this.shown
  }

  apply(contents: WebContents): void {
    if (contents.isDestroyed()) return
    // Reapplying the same zoom on every tab activation can trigger a needless viewport/layout
    // update (visible on Home's viewport-sized background). Only sync tabs whose zoom is stale.
    if (contents.getZoomFactor() !== this.shown) contents.setZoomFactor(this.shown)
  }

  attach(contents: WebContents): void {
    if (this.attached.has(contents)) return
    this.attached.add(contents)
    // Not 'manual': in that mode Chromium records setZoomFactor but never applies it to the page
    // until the next navigation, so the gesture looked dead until a reload. 'isolated' applies each
    // frame at once and keeps same-origin tabs from sharing Chromium's per-host level.
    contents.setZoomMode('isolated')
    contents.on('before-mouse-event', (event, input) => {
      if (input.type === 'mouseMove' || input.type === 'mouseWheel') {
        this.lastPoint.set(contents, { x: input.x, y: input.y })
      }
      if (input.type !== 'mouseWheel' || !wheelZoomModifiers(input.modifiers)) return
      event.preventDefault()
      this.wheelAt = performance.now()
      const wheel = input as MouseWheelInputEvent
      this.emitWheel(contents, wheel.deltaY ?? 0, 0, { x: input.x, y: input.y })
    })
    contents.on('zoom-changed', (_event, direction) => {
      if (performance.now() - this.wheelAt < 80) return
      const point = this.lastPoint.get(contents) ?? { x: 400, y: 300 }
      this.emitWheel(contents, direction === 'in' ? -ZOOM_KEYBOARD_NOTCH : ZOOM_KEYBOARD_NOTCH, 0, point)
    })
    contents.on('destroyed', () => {
      this.lastPoint.delete(contents)
    })
  }

  /** Toolbar path and tests: same IPC the page uses after forwarding. */
  wheelStage(_contents: WebContents | null, deltaY: number, deltaMode: number, point: Point): void {
    this.emitWheel(null, deltaY, deltaMode, point)
  }

  nudge(_contents: WebContents | null, in_: boolean, size: { width: number; height: number }): void {
    this.emitWheel(null, in_ ? -ZOOM_KEYBOARD_NOTCH : ZOOM_KEYBOARD_NOTCH, 0, { x: size.width / 2, y: size.height / 2 })
  }

  reset(_contents: WebContents | null, size: { width: number; height: number }): void {
    if (this.window.isDestroyed()) return
    this.window.webContents.send('rocket:browser-zoom-reset', { x: size.width / 2, y: size.height / 2 })
  }

  frame(contents: WebContents | null, factor: number, from: number, point: Point): void {
    if (!contents || contents.isDestroyed()) return
    this.shown = factor
    contents.setZoomFactor(factor)
    this.fixScroll(contents, point, from, factor)
  }

  settled(): void {
    this.saved()
  }

  private emitWheel(_contents: WebContents | null, deltaY: number, deltaMode: number, point: Point): void {
    if (this.window.isDestroyed()) return
    this.window.webContents.send('rocket:browser-page-wheel', { deltaY, deltaMode, x: point.x, y: point.y })
  }

  private fixScroll(contents: WebContents, point: Point, from: number, to: number): void {
    if (from === to) return
    const state = this.scrollFixes.get(contents) ?? { fixed: from, pending: null, running: false }
    state.pending = { point, to }
    this.scrollFixes.set(contents, state)
    void this.drainScrollFixes(contents, state)
  }

  private async drainScrollFixes(contents: WebContents, state: ScrollFixState): Promise<void> {
    if (state.running) return
    state.running = true
    try {
      while (state.pending && !contents.isDestroyed()) {
        const { point, to } = state.pending
        state.pending = null
        if (state.fixed === to) continue
        const ratio = to / state.fixed
        const { x, y } = point
        try {
          await contents.executeJavaScript(
            `(function(){const r=${ratio},x=${x},y=${y};window.scrollTo((scrollX+x)*r-x,(scrollY+y)*r-y);})()`,
            true
          )
          state.fixed = to
        } catch {
          // A navigation or destroyed frame can invalidate the correction; the next frame can retry.
        }
      }
    } finally {
      state.running = false
      if (state.pending && !contents.isDestroyed()) void this.drainScrollFixes(contents, state)
    }
  }

}
