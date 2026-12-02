import { sidePanelOpen, useApp } from '../store.ts'
import { PlaceSwitch } from './PlaceSwitch.tsx'

// The window bar and its controls (docs/mockups/top-bar.html, C2 without the chat tabs). The bar is
// the window's top row, above every column, so it belongs to no one chat; the window controls
// always end it. While the side panel is open its places switch leads the panel's tab line
// (PlaceSwitch.tsx); closed, the switch waits here beside the controls. The bar and the empty part
// of the tab strip are native drag regions (`-webkit-app-region: drag`, in styles.css), so the
// window manager or compositor moves the window itself. That matters on Wayland, where an app
// cannot place its own window or read the cursor, so moving it from script (tried before) never
// worked.

/** A control's mark on a 10px grid, drawn as the reference Chrome frame draws them: a bar, a box
    with a heavier top, a cross. */
function ControlGlyph({ children }: { children: React.ReactNode }) {
  return <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>{children}</svg>
}

export function WindowControls() {
  return (
    <div className="window-controls" role="group" aria-label="Window controls">
      <button type="button" className="wc" aria-label="Minimize window" onClick={() => window.rocket.window.minimize()}>
        <ControlGlyph><path d="M0 9h10" /></ControlGlyph>
      </button>
      <button type="button" className="wc" aria-label="Zoom window" onClick={() => window.rocket.window.toggleMaximize()}>
        <ControlGlyph><rect x=".8" y=".8" width="8.4" height="8.4" /><path d="M0 1.3h10" /></ControlGlyph>
      </button>
      <button type="button" className="wc wc-close" aria-label="Close window" onClick={() => window.rocket.window.close()}>
        <ControlGlyph><path d="M1 1l8 8M9 1l-8 8" /></ControlGlyph>
      </button>
    </div>
  )
}

export function WindowBar() {
  const open = useApp(sidePanelOpen)
  return (
    <header className="window-bar">
      <div className="window-end">
        {!open && <PlaceSwitch />}
        <WindowControls />
      </div>
    </header>
  )
}
