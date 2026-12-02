import { createContext, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText } from 'lucide-react'
import { sideShown, useApp } from '../store.ts'
import { labelOf, type SectionId } from '../toolbar.ts'
import { ArtifactPanel } from './ArtifactPanel.tsx'
import { BrowserPanel } from './BrowserPanel.tsx'
import { LibraryPanel } from './LibraryPanel.tsx'
import { PlaceIcon } from './PlaceIcons.tsx'
import { PlaceSwitch } from './PlaceSwitch.tsx'
import { ToolsPanel } from './ToolsPanel.tsx'

// The side panel's shell (docs/mockups/browser-shell-clone.html, README "The side panel"), after
// a Chrome window's frame: the tab strip on top, then the shown place's toolbar row and its stage.
// Every place sits in the chat card's inset frame with the composer's lit edge. The switch between
// Browser, Files and Tools leads the tab strip (PlaceSwitch.tsx), the same for every place; the
// window controls stay in the window bar (WindowControls.tsx). The place that is shown reaches the two spots that belong to the shell (the tab strip and the toolbar row) through
// portals, so each place keeps its own state and the shell holds none of it. Closed, the panel
// stays mounted but takes no room. An artifact (a file preview or a turn's changes) takes the
// content area, with no place marked as shown.

type Slots = { strip: HTMLElement | null; address: HTMLElement | null }
const SideSlots = createContext<Slots>({ strip: null, address: null })

/** The browser's toolbar row under the tab strip: nav, the address field and the browser's keys. */
export function AddressSlot({ children }: { children: React.ReactNode }) {
  const { address } = useContext(SideSlots)
  return address ? createPortal(children, address) : null
}

/** What a place puts in the tab strip, before the window controls. */
export function StripSlot({ children }: { children: React.ReactNode }) {
  const { strip } = useContext(SideSlots)
  return strip ? createPortal(children, strip) : null
}

/** The strip of a place that has one tab: its own name, in the selected tab's shape. */
export function PlaceTab({ id }: { id: SectionId }) {
  const toolbar = useApp((state) => state.toolbar)
  return (
    <StripSlot>
      <div className="btabs">
        <div className="btabs-list" style={{ '--tabs': 1, '--pinned': 0 } as React.CSSProperties}>
          <div className="btab is-active is-place" role="tab" aria-selected>
            <span className="btab-icon"><PlaceIcon id={id} size={16} /></span>
            <span className="btab-title">{labelOf(toolbar, id)}</span>
          </div>
        </div>
      </div>
    </StripSlot>
  )
}

function ArtifactTab() {
  const kind = useApp((state) => state.artifact?.kind)
  return (
    <StripSlot>
      <div className="btabs">
        <div className="btabs-list" style={{ '--tabs': 1, '--pinned': 0 } as React.CSSProperties}>
          <div className="btab is-active is-place" role="tab" aria-selected>
            <span className="btab-icon"><FileText size={14} /></span>
            <span className="btab-title">{kind === 'changes' ? 'Changes' : 'Preview'}</span>
          </div>
        </div>
      </div>
    </StripSlot>
  )
}

export function SidePanel() {
  const side = useApp(sideShown)
  const artifact = useApp((state) => state.artifact !== null)
  const [strip, setStrip] = useState<HTMLElement | null>(null)
  const [address, setAddress] = useState<HTMLElement | null>(null)
  const open = artifact || side !== null
  return (
    <SideSlots.Provider value={{ strip, address }}>
      <section className={`side${open ? '' : ' is-closed'}`} data-place={artifact ? 'artifact' : side ?? 'closed'} aria-label="Side panel">
        <div className="side-strip">
          {open && <PlaceSwitch />}
          <div className="side-strip-slot" ref={setStrip} />
        </div>
        <div className="side-address" ref={setAddress} />
        <div className="side-frame">
          {artifact ? <><ArtifactTab /><ArtifactPanel /></>
            : side === 'tools' ? <ToolsPanel />
            : side === 'library' ? <LibraryPanel />
            : side === 'browser' ? <BrowserPanel />
            : null}
        </div>
      </section>
    </SideSlots.Provider>
  )
}
