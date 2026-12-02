

export function sizeOf(bytes: number | null): string {
  if (bytes === null) return ''
  return bytes < 1_000 ? `${bytes}B` : bytes < 1_000_000 ? `${Math.round(bytes / 1_000)}kB` : `${(bytes / 1_000_000).toFixed(1)}MB`
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Modifier names (Shift+Control) as the protocol's bit mask. */
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Shift: 8 }

export function modifierBits(names: string | null): number {
  let bits = 0
  for (const modifier of (names ?? '').split('+').map((part) => part.trim()).filter(Boolean)) {
    if (!(modifier in MODIFIERS)) throw new Error(`"${modifier}" is not a modifier key. Use Control, Shift, Alt or Meta.`)
    bits |= MODIFIERS[modifier]!
  }
  return bits
}

/**
 * Runs in a parent frame: where the child frame at `index` starts, in this frame's viewport,
 * scrolling it into view first. Cross-origin children are matched by their window, which a
 * parent may compare; name and address are the fallbacks.
 */
export function frameOwnerBox(index: number, name: string, url: string): { x: number; y: number } | null {
  const owners = [...document.querySelectorAll('iframe,frame,object,embed')] as HTMLIFrameElement[]
  const win = index >= 0 ? window.frames[index] : undefined
  const el = owners.find((owner) => win && owner.contentWindow === win)
    ?? owners.find((owner) => name && owner.getAttribute('name') === name)
    ?? owners.find((owner) => owner.src && url.startsWith(owner.src))
  if (!el) return null
  const first = el.getBoundingClientRect()
  if (first.bottom < 0 || first.top > innerHeight || first.right < 0 || first.left > innerWidth) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  }
  const box = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  return { x: box.left + el.clientLeft + parseFloat(style.paddingLeft), y: box.top + el.clientTop + parseFloat(style.paddingTop) }
}
