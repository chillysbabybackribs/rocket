/** How close to an edge counts as "there" for pinning and jump buttons. */
export const EDGE_TOLERANCE = 80

export function distanceFromBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight
}

export function distanceFromTop(element: HTMLElement): number {
  return element.scrollTop
}

export function isAtBottom(element: HTMLElement, tolerance = EDGE_TOLERANCE): boolean {
  return distanceFromBottom(element) <= tolerance
}

export function isAtTop(element: HTMLElement, tolerance = EDGE_TOLERANCE): boolean {
  return distanceFromTop(element) <= tolerance
}

/**
 * Keep a scroll box at its bottom as its content grows, until the reader scrolls away. Its own
 * snaps are not the reader: their scroll event arrives a frame later, by when more content may
 * have landed, and judging the position then would let go of the bottom by itself.
 */
export function stickToBottom(element: HTMLElement, tolerance = 48): { snap: () => void; onScroll: () => void; release: () => void; stuck: () => boolean } {
  let stuck = true
  let placed: number | null = null
  return {
    snap: () => {
      if (!stuck) return
      element.scrollTop = element.scrollHeight
      placed = element.scrollTop
    },
    onScroll: () => {
      if (placed !== null && Math.abs(element.scrollTop - placed) < 1) return
      placed = null
      stuck = isAtBottom(element, tolerance)
    },
    release: () => {
      stuck = false
      placed = null
    },
    stuck: () => stuck
  }
}

/** Scroll the transcript to its end; repeat across frames and content resizes. */
export function scrollToBottom(element: HTMLElement, anchor?: HTMLElement | null): void {
  element.scrollTop = element.scrollHeight
  anchor?.scrollIntoView({ block: 'end', behavior: 'instant' })
  element.scrollTop = element.scrollHeight
}

/** The last turn in the transcript (the one that should fill the view when new). */
export function fillTurnElement(
  scroller: HTMLElement,
  preferred?: HTMLElement | null | undefined
): HTMLElement | null {
  if (preferred?.classList.contains('is-fill')) return preferred
  const inner = scroller.firstElementChild as HTMLElement | null
  if (!inner) return preferred ?? null
  const articles = inner.querySelectorAll(':scope > article.turn')
  const last = articles[articles.length - 1] as HTMLElement | undefined
  return last ?? preferred ?? null
}

/** Scroll offset that pins a fill turn's top (the user's message) under the inner padding. */
export function taskViewScrollTop(scroller: HTMLElement, turn: HTMLElement | null | undefined): number | null {
  turn = fillTurnElement(scroller, turn)
  if (!turn?.classList.contains('is-fill')) return null
  const inner = scroller.firstElementChild as HTMLElement | null
  const padTop = inner ? parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0
  // offsetTop lies after zoom/reflow; the gap from the scroller's top to the turn is what matters.
  const scrollerTop = scroller.getBoundingClientRect().top
  const turnTop = turn.getBoundingClientRect().top
  return Math.max(0, scroller.scrollTop + (turnTop - scrollerTop) - padTop)
}

export function isAtTaskView(
  scroller: HTMLElement,
  turn: HTMLElement | null | undefined,
  tolerance = EDGE_TOLERANCE
): boolean {
  const top = taskViewScrollTop(scroller, turn)
  if (top === null) return false
  return Math.abs(scroller.scrollTop - top) <= tolerance
}

/** True when the reader is following the latest turn (bottom or task-view pin). */
export function isFollowingLatest(
  scroller: HTMLElement,
  turn: HTMLElement | null | undefined,
  tolerance = EDGE_TOLERANCE
): boolean {
  turn = fillTurnElement(scroller, turn)
  return isAtBottom(scroller, tolerance) || isAtTaskView(scroller, turn, tolerance)
}

/** Pin a fill turn's top (the user's message) to the transcript viewport; older turns sit above. */
export function scrollToTaskView(scroller: HTMLElement, turn: HTMLElement | null | undefined): void {
  const top = taskViewScrollTop(scroller, turn)
  if (top === null) scrollToBottom(scroller, turn)
  else scroller.scrollTop = top
}

function snapPinned(scroller: HTMLElement, anchor: HTMLElement | null | undefined): void {
  const turn = fillTurnElement(scroller, anchor)
  if (turn?.classList.contains('is-fill')) scrollToTaskView(scroller, turn)
  else scrollToBottom(scroller, turn)
}

/** Pin the task view once layout and fill height have settled (new turn, resize, zoom). */
export function snapTaskViewSoon(scroller: HTMLElement, turn: HTMLElement | null | undefined): void {
  const run = (): void => snapPinned(scroller, turn)
  run()
  requestAnimationFrame(() => {
    run()
    requestAnimationFrame(() => {
      run()
      const el = fillTurnElement(scroller, turn)
      if (!el?.classList.contains('is-fill')) return
      const observer = new ResizeObserver(run)
      observer.observe(el)
      requestAnimationFrame(() => observer.disconnect())
    })
  })
}

/** Run `scrollToBottom` on the next frames so layout and content-visibility can catch up. */
export function scrollToBottomSoon(element: HTMLElement, anchor?: HTMLElement | null): void {
  scrollToBottom(element, anchor)
  requestAnimationFrame(() => {
    scrollToBottom(element, anchor)
    requestAnimationFrame(() => scrollToBottom(element, anchor))
  })
}

/** While `active`, keep the bottom in view whenever the scroller or anchor grows. */
export function followBottom(
  element: HTMLElement,
  anchor: HTMLElement | null | undefined,
  active: () => boolean,
  ms = 2_500
): () => void {
  const snap = (): void => {
    if (active()) snapPinned(element, anchor)
  }
  snap()
  snapTaskViewSoon(element, anchor)
  const observer = new ResizeObserver(snap)
  observer.observe(element)
  if (anchor) observer.observe(anchor)
  const parent = anchor?.parentElement
  if (parent && parent !== element) observer.observe(parent)
  const stop = window.setTimeout(() => observer.disconnect(), ms)
  return () => {
    observer.disconnect()
    window.clearTimeout(stop)
  }
}
