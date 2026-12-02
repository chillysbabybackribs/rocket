import { useEffect, useRef, useState } from 'react'
import { usePaneChatId } from '../pane.ts'
import { chatStatus, useApp, viewOf } from '../store.ts'

// A chat's phase, carried on the pane so the tab and composer outline can follow it in CSS
// Working while the chat works, waiting while it needs the user, landing
// for a moment when a turn completes here and cutting when one fails. It draws nothing itself;
// the plume that once rose behind the transcript was taken out with the composer redesign
// (docs/mockups/composer-concepts.html).

type Settle = 'landing' | 'cutting'
const SETTLE_MS = 1900

export function Launch() {
  const chatId = usePaneChatId()
  const status = useApp((state) => chatStatus(state, chatId).status)
  const provider = useApp((state) => chatStatus(state, chatId).provider)
  const lastTurn = useApp((state) => viewOf(state, chatId).turns.at(-1)?.status)
  const [settle, setSettle] = useState<Settle | null>(null)
  const before = useRef({ chatId, status })
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Only a turn that ends while this pane shows it lands or cuts out; opening a finished chat doesn't.
  useEffect(() => {
    const prev = before.current
    before.current = { chatId, status }
    clearTimeout(timer.current)
    const ended = prev.chatId === chatId && prev.status === 'working' && status !== 'working'
    const next: Settle | null = !ended ? null : status === 'failed' ? 'cutting' : lastTurn === 'completed' ? 'landing' : null
    setSettle(next)
    if (next) timer.current = setTimeout(() => setSettle(null), SETTLE_MS)
  }, [chatId, status, lastTurn])
  useEffect(() => () => clearTimeout(timer.current), [])

  const phase = status === 'working' ? 'working' : settle ?? (status === 'waiting' ? 'waiting' : '')
  return <div className="launch" data-phase={phase} data-provider={provider ?? undefined} aria-hidden />
}
