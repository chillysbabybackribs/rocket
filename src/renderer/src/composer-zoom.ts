import { createZoom } from './transcript-zoom.ts'

/** Alt or Ctrl/⌘ + wheel over the composer zooms its typing size, shared across every pane. */
export const attachComposerZoom = createZoom('rocket.composerZoom')
