import { go } from '../app-map.ts'
import { sideShown, useApp } from '../store.ts'
import { accessibleName, labelOf, type SectionId } from '../toolbar.ts'
import { PlaceIcon } from './PlaceIcons.tsx'

// The switch between the side panel's places: Browser, Files and Tools as icons in a faint track
// (docs/mockups/places-strip, icons in docs/mockups/places-polish). While the panel is
// open it leads the panel's own tab line, before a hairline and the shown place's tabs, so it sits
// beside what it changes and in the same spot for all three places. With the panel closed there
// is no tab line, so the window bar shows it beside the window controls. The shown place's key is
// raised in a faint track as the composer's model picker raises its chosen provider; pressing it again closes the panel.

/** The order along the switch. */
const ORDER: SectionId[] = ['browser', 'library', 'tools']

const shortcutOf = (id: SectionId): string => ({ browser: '⌃⇧B', library: '⌃⇧L', tools: '⌃⇧T' }[id])

const openPlace: Record<SectionId, () => void> = {
  browser: () => { void go('browser') },
  library: () => { void go('library') },
  tools: () => { void go('tools') }
}

function PlaceKey({ id }: { id: SectionId }) {
  const toolbar = useApp((state) => state.toolbar)
  const side = useApp(sideShown)
  const on = side === id
  const toggle = (): void => { if (on) void go('chat'); else openPlace[id]() }
  return (
    <button
      type="button"
      className={`place-key${on ? ' is-on' : ''}`}
      data-section={id}
      data-nav={id}
      aria-label={accessibleName(toolbar, id)}
      aria-pressed={on}
      title={`${on ? 'Close' : 'Show'} ${labelOf(toolbar, id)} (${shortcutOf(id)})`}
      onClick={() => {
        window.rocket.browser.send({ type: 'userControl' })
        toggle()
      }}
    >
      <PlaceIcon id={id} />
    </button>
  )
}

export function PlaceSwitch() {
  return (
    <>
      <nav className="place-switch" aria-label="Side panel places">
        {ORDER.map((id) => <PlaceKey key={id} id={id} />)}
      </nav>
      <span className="place-divider" aria-hidden />
    </>
  )
}
