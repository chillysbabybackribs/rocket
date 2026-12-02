import { useEffect, useState } from 'react'
import { clockText, msToNextMinute } from '../clock.ts'

// The time, centered in the top window bar, in the usage line's voice (docs/mockups/clock, A).

export function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    // A timer per minute boundary rather than a fixed interval, so the minute turns on time and
    // the clock catches up as soon as the machine wakes.
    let timer: ReturnType<typeof setTimeout>
    const tick = (): void => {
      const date = new Date()
      setNow(date)
      timer = setTimeout(tick, msToNextMinute(date))
    }
    tick()
    return () => clearTimeout(timer)
  }, [])
  return <div className="clock" aria-hidden>{clockText(now)}</div>
}
