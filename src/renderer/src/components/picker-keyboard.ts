import type { KeyboardEvent } from 'react'

// These compact dialogs keep Tab inside their native surface; Escape is handled by the overlay.
export function pickerKeyboard(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return
  event.preventDefault()
  event.stopPropagation()
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
    .filter(item => item.tabIndex >= 0)
  const current = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement)
  const next = (current + (event.shiftKey ? -1 : 1) + items.length) % items.length
  items[next]?.focus()
}
