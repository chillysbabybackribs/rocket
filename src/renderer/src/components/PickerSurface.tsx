import type { ReactNode } from 'react'
import { NativeOverlay } from './NativeOverlay.tsx'

// Keep the native view stable as model lists and descriptions change. The panel is positioned
// inside it; the transparent remainder dismisses the picker without moving the browser.
export function PickerSurface({ anchor, close, children }: { anchor: HTMLElement | null; close: () => void; children: ReactNode }) {
  const rect = anchor?.getBoundingClientRect()
  const width = Math.min(318, innerWidth - 16)
  const center = rect ? rect.left + rect.width / 2 - width / 2 : 8
  const left = Math.max(8, Math.min(center, innerWidth - width - 8))
  const above = (rect?.top ?? 0) > innerHeight / 2
  const edge = above ? innerHeight - (rect?.top ?? 0) + 8 : (rect?.bottom ?? 0) + 8
  return <NativeOverlay anchor={anchor} viewport onDismiss={close}>
    <div style={{ position: 'fixed', inset: 0 }} onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
      <div style={{ position: 'absolute', left, width, ...(above ? { bottom: edge } : { top: edge }), maxHeight: Math.max(120, innerHeight - edge - 12), overflow: 'auto', borderRadius: 12 }}>
        {children}
      </div>
    </div>
  </NativeOverlay>
}
