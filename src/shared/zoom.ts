// Shared zoom curve for the chat transcript (CSS zoom) and the embedded browser (page zoom).

export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 2.5
/** Zoom grows by e^(RATE · pixels) per pixel of wheel: a mouse notch (100 px) is about 16 %. */
const RATE = 0.0015
/** The easing's time constant in ms: most of the way there in a tenth of a second. */
export const ZOOM_EASE_MS = 70
/** Wheel travel for one Ctrl + or Ctrl − step, matching a typical mouse notch. */
export const ZOOM_KEYBOARD_NOTCH = 100

/** Whether a wheel event should zoom: Alt + scroll, or Ctrl/⌘ + scroll / touchpad pinch. */
export function wheelZoomGesture(keys: {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}): boolean {
  if (keys.shiftKey) return false
  if (keys.altKey && !keys.ctrlKey && !keys.metaKey) return true
  if ((keys.ctrlKey || keys.metaKey) && !keys.altKey) return true
  return false
}

/** Same check for Electron `before-mouse-event` modifier names. */
export function wheelZoomModifiers(mods: string[] | undefined): boolean {
  const list = mods ?? []
  const alt = list.some((mod) => mod === 'alt')
  const ctrl = list.some((mod) => mod === 'control' || mod === 'ctrl')
  const meta = list.some((mod) => mod === 'meta' || mod === 'command' || mod === 'cmd')
  const shift = list.some((mod) => mod === 'shift')
  return wheelZoomGesture({ altKey: alt, ctrlKey: ctrl, metaKey: meta, shiftKey: shift })
}

/** A wheel event's travel in pixels, whatever unit the device reports it in. */
export function wheelPixels(delta: number, mode: number): number {
  return mode === 1 ? delta * 16 : mode === 2 ? delta * 400 : delta
}

/** Where the zoom heads after `pixels` of wheel, a negative delta (wheel up) zooming in. */
export function zoomTarget(target: number, pixels: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, target * Math.exp(-pixels * RATE)))
}

/** One frame's step from `shown` toward `target`, `ms` after the last; lands exactly when near. */
export function easeZoom(shown: number, target: number, ms: number): number {
  const gap = Math.log(target / shown)
  if (Math.abs(gap) < 0.0015) return target
  return shown * Math.exp(gap * (1 - Math.exp(-ms / ZOOM_EASE_MS)))
}
