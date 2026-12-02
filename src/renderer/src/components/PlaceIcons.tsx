import { Folder, Globe, Wrench } from 'lucide-react'
import type { SectionId } from '../toolbar.ts'

// The marks for Browser, Files (the library) and Tools, on the places switch and the panel's tab:
// the same icon set as the browser's tabs and toolbar (docs/mockups/places-polish), a globe, a
// folder and a wrench, at 16px so they centre on whole pixels in a 30 by 26 key.

const ICONS = { browser: Globe, library: Folder, tools: Wrench }

export function PlaceIcon({ id, size = 16 }: { id: SectionId; size?: number }) {
  const Icon = ICONS[id]
  return <Icon className="place-icon" size={size} strokeWidth={1.75} aria-hidden />
}
