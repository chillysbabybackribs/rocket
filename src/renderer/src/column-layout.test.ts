import { test } from 'node:test'
import assert from 'node:assert/strict'
import { columnLayout, eastWidthOnSidePanelClose, resizeColumns, COLUMN_GAP } from './column-layout.ts'

const defaults = { width: 1600, mainCount: 1, eastCount: 1, panel: true, browserWidth: null, eastWidth: null }
test('all configurations fit the window, including oversized and invalid saved widths', () => {
  for (const width of [0, 600, 1000, 1600, 3000]) {
    for (const panel of [false, true]) for (const eastCount of [0, 1, 2]) {
      for (const browserWidth of [null, -1, NaN, Infinity, 2000]) {
        const layout = columnLayout({ ...defaults, width, panel, eastCount, browserWidth, eastWidth: 1800 })
        const available = Math.max(0, width - COLUMN_GAP * (layout.columns.length - 1))
        assert.ok(Math.abs(layout.widths.reduce((a, b) => a + b, 0) - available) < 0.001)
        layout.widths.forEach((value, i) => assert.ok(Number.isFinite(value) && value >= layout.minimums[i]! - 0.001))
      }
    }
  }
})
test('both dividers preserve the nonadjacent column and clamp at either limit', () => {
  const layout = columnLayout({ ...defaults, width: 2400 })
  for (const index of [0, 1]) for (const delta of [-10000, -50, 50, 10000]) {
    const widths = resizeColumns(layout, index, delta)
    const other = index === 0 ? 2 : 0
    assert.equal(widths[other], layout.widths[other])
    assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 2384) < 0.001)
    widths.forEach((value, i) => assert.ok(value >= layout.minimums[i]! - 0.001))
    const restored = columnLayout({ ...defaults, width: 2400, browserWidth: widths[1]!, eastWidth: widths[2]! })
    widths.forEach((value, i) => assert.ok(Math.abs(restored.widths[i]! - value) < 0.001))
  }
})
test('adding chats grants their card more room; temporary fitting leaves preferences intact', () => {
  const single = columnLayout(defaults)
  const multiple = columnLayout({ ...defaults, mainCount: 2 })
  assert.ok(multiple.widths[0]! > single.widths[0]!)
  const prefs = { ...defaults, width: 2400, browserWidth: 900, eastWidth: 600 }
  const before = columnLayout(prefs)
  columnLayout({ ...prefs, width: 900 })
  assert.deepEqual(columnLayout(prefs), before)
})
test('without the side panel, main and east balance when east width is cleared', () => {
  const prefs = { ...defaults, width: 2400, browserWidth: 800, eastWidth: 500 }
  const stale = columnLayout({ ...prefs, panel: false, eastCount: 1 })
  assert.ok(Math.abs(stale.widths[0]! - stale.widths[1]!) > 200)
  const balanced = columnLayout({ ...prefs, panel: false, eastCount: 1, eastWidth: null })
  assert.ok(Math.abs(balanced.widths[0]! - balanced.widths[1]!) < 1)
})
test('with only two chat cards visible, main and east share space evenly by default', () => {
  const layout = columnLayout({ ...defaults, width: 2400, mainCount: 2, eastCount: 2, panel: false, eastWidth: null })
  assert.ok(Math.abs(layout.widths[0]! - layout.widths[1]!) < 1)
})
test('eastWidthOnSidePanelClose clears a stale east width only when the side panel closes', () => {
  const base = { hadSidePanel: true, sidePanelOpen: false, hasEastColumn: true, eastWidth: 500 as number | null }
  assert.equal(eastWidthOnSidePanelClose(base), null)
  assert.equal(eastWidthOnSidePanelClose({ ...base, eastWidth: null }), undefined)
  assert.equal(eastWidthOnSidePanelClose({ ...base, sidePanelOpen: true }), undefined)
  assert.equal(eastWidthOnSidePanelClose({ ...base, hadSidePanel: false }), undefined)
  assert.equal(eastWidthOnSidePanelClose({ ...base, hasEastColumn: false }), undefined)
})
test('a saved browser width leaves the two chat cards equal, one pane each or two', () => {
  // The case that was off: the browser dragged wide with one chat, then a chat opened beyond it.
  const live = columnLayout({ ...defaults, width: 2560 - 2 * COLUMN_GAP, browserWidth: 1189 })
  assert.ok(Math.abs(live.widths[0]! - live.widths[2]!) < 1)
  assert.ok(Math.abs(live.widths[1]! - 1189) < 1)
  // Two panes side by side in main and one in east: every pane the same width.
  const mixed = columnLayout({ ...defaults, width: 3000, mainCount: 2, browserWidth: 900 })
  assert.ok(Math.abs(mixed.widths[0]! / 2 - mixed.widths[2]!) < 1)
  // Without the side panel, too.
  const cards = columnLayout({ ...defaults, width: 3000, mainCount: 2, panel: false })
  assert.ok(Math.abs(cards.widths[0]! / 2 - cards.widths[1]!) < 1)
})
test('a saved east width still pins the east card where the user dragged it', () => {
  const layout = columnLayout({ ...defaults, width: 2400, browserWidth: 900, eastWidth: 500 })
  assert.ok(Math.abs(layout.widths[2]! - 500) < 1)
})
