// The window-bar clock's text: a 12-hour clock without AM or PM, as the user asked (10:45, then 1:05).

export function clockText(date: Date): string {
  const hours = date.getHours() % 12 || 12
  return `${hours}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Milliseconds until the next minute begins, plus a little so the timer lands inside it. */
export function msToNextMinute(date: Date): number {
  return 60_000 - (date.getSeconds() * 1000 + date.getMilliseconds()) + 50
}
