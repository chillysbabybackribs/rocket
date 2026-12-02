import { useEffect, useState } from 'react'

// Running turn and worker clocks share one timer, however many cards are visible.
const listeners = new Set<(now: number) => void>()
let timer: ReturnType<typeof setInterval> | undefined
let now = Date.now()

function tick(): void {
  now = Date.now()
  for (const listener of listeners) listener(now)
}

function subscribe(listener: (now: number) => void): () => void {
  listeners.add(listener)
  listener(now = Date.now())
  timer ??= setInterval(tick, 1_000)
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

/** The current time while a displayed duration is running. */
export function useSecondTicker(active: boolean): number {
  const [value, setValue] = useState(now)
  useEffect(() => active ? subscribe(setValue) : undefined, [active])
  return value
}
