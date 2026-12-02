import assert from 'node:assert/strict'
import { test } from 'node:test'
import { distanceFromBottom, distanceFromTop, isAtBottom, isAtTop, scrollToBottom, stickToBottom } from './transcript-scroll.ts'

function scroller(height: number, scrollHeight: number, scrollTop = 0): HTMLElement {
  return {
    clientHeight: height,
    scrollHeight,
    scrollTop,
    scrollIntoView: () => {}
  } as unknown as HTMLElement
}

test('edge distance and pinning', () => {
  const box = scroller(400, 1000, 520)
  assert.equal(distanceFromBottom(box), 80)
  assert.equal(distanceFromTop(box), 520)
  assert.equal(isAtBottom(box), true)
  assert.equal(isAtTop(box), false)
  box.scrollTop = 0
  assert.equal(isAtTop(box), true)
  assert.equal(isAtBottom(box), false)
})

/** A box whose scrollTop clamps the way a browser's does. */
function clamped(height: number, scrollHeight: number): HTMLElement & { scrollHeight: number } {
  let top = 0
  const box = {
    clientHeight: height,
    scrollHeight,
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.max(0, Math.min(value, box.scrollHeight - box.clientHeight)) }
  }
  return box as unknown as HTMLElement & { scrollHeight: number }
}

test('content that lands before a snap\'s scroll event does not let go of the bottom', () => {
  const box = clamped(400, 1000)
  const stick = stickToBottom(box)
  stick.snap()
  assert.equal(box.scrollTop, 600)
  box.scrollHeight = 1400
  stick.onScroll()
  assert.equal(stick.stuck(), true)
  stick.snap()
  assert.equal(box.scrollTop, 1000)
})

test('the reader scrolling up lets go, and scrolling back to the bottom takes hold again', () => {
  const box = clamped(400, 1000)
  const stick = stickToBottom(box)
  stick.snap()
  box.scrollTop = 200
  stick.onScroll()
  assert.equal(stick.stuck(), false)
  box.scrollHeight = 1200
  stick.snap()
  assert.equal(box.scrollTop, 200)
  box.scrollTop = 800
  stick.onScroll()
  assert.equal(stick.stuck(), true)
})

test('a release holds until the reader comes back down', () => {
  const box = clamped(400, 1000)
  const stick = stickToBottom(box)
  stick.snap()
  stick.release()
  box.scrollHeight = 1300
  stick.snap()
  assert.equal(box.scrollTop, 600)
})

test('scrollToBottom sets scrollTop to scrollHeight', () => {
  const box = scroller(400, 900, 100)
  scrollToBottom(box)
  assert.equal(box.scrollTop, 900)
})
