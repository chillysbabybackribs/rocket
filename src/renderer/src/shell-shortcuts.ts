import { act, go } from './app-map.ts'
import { focusPane, peekState, sideShown } from './store.ts'
/** Ctrl/Cmd+Shift shortcuts for the shell (same paths as the band's places). */
export function bindShellShortcuts(): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'b') {
      event.preventDefault()
      window.rocket.browser.send({ type: 'userControl' })
      void go(sideShown(peekState()) === 'browser' ? 'chat' : 'browser')
      return
    }
    if (key === 'l') { event.preventDefault(); window.rocket.browser.send({ type: 'userControl' }); void go(sideShown(peekState()) === 'library' ? 'chat' : 'library'); return }
    if (key === 't') { event.preventDefault(); window.rocket.browser.send({ type: 'userControl' }); void go(sideShown(peekState()) === 'tools' ? 'chat' : 'tools'); return }
    if (key === '0') {
      event.preventDefault()
      window.rocket.browser.send({ type: 'userControl' })
      void go('chat')
      return
    }
    if (key === 'n') {
      event.preventDefault()
      void act('pane.add')
      return
    }
    if (key === 'w') {
      event.preventDefault()
      void act('pane.close', { pane: peekState().focused })
      return
    }
    if (key === ']' || key === '}') {
      const { panes, focused } = peekState()
      if (panes.length <= 1) return
      event.preventDefault()
      focusPane((focused + 1) % panes.length)
      return
    }
    if (key === '[' || key === '{') {
      const { panes, focused } = peekState()
      if (panes.length <= 1) return
      event.preventDefault()
      focusPane((focused + panes.length - 1) % panes.length)
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
