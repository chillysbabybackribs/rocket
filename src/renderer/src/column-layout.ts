// All shell columns share one budget. Preferences describe intent; fitting a smaller window
// never writes back to them, so returning to a larger screen restores the chosen sizes.
//
// Width prefs: `browserWidth` is the side panel column; `eastWidth` is the east chat card.
// Every chat pane should come out the same width, so the chat cards share what the side panel
// leaves by how many panes stand side by side in each (two when a card holds more than one). A
// null east width means that even split; a saved one is the user's divider choice and pins the
// east card. Opening an east card or closing the side panel clears a saved east width, so freed
// or new space is never left on one card alone (see eastWidthOnSidePanelClose below and store.ts).
export type Column = 'main' | 'browser' | 'east'
export type ColumnLayout = { columns: Column[]; widths: number[]; minimums: number[] }
export const COLUMN_GAP = 8

export function columnLayout(input: {
  width: number; mainCount: number; eastCount: number; panel: boolean
  browserWidth: number | null; eastWidth: number | null
}): ColumnLayout {
  const columns: Column[] = ['main']
  if (input.panel) columns.push('browser')
  if (input.eastCount) columns.push('east')
  const available = Math.max(0, input.width - COLUMN_GAP * (columns.length - 1))
  const minimums = columns.map(column => column === 'browser' ? 360
    : column === 'main' ? (input.mainCount > 1 ? 640 : 380)
      : input.eastCount > 1 ? 640 : 320)
  const minimumTotal = minimums.reduce((a, b) => a + b, 0)
  if (available < minimumTotal) {
    const fitted = minimums.map(value => value * available / minimumTotal)
    return { columns, widths: fitted, minimums: fitted }
  }
  const weights = columns.map(column => column === 'browser' ? 1.15
    : column === 'main' ? (input.mainCount > 1 ? 2 : 1)
      : input.eastCount > 1 ? 2 : 1)
  const totalWeight = weights.reduce((a, b) => a + b, 0)
  const preferred = (value: number | null, fallback: number): number =>
    value !== null && Number.isFinite(value) && value > 0 ? value : fallback
  const browser = columns.indexOf('browser')
  const browserDesired = browser < 0 ? 0 : preferred(input.browserWidth, available * weights[browser]! / totalWeight)
  // The chat cards split what the side panel leaves, so a saved browser width does not make one
  // chat card wider than the other.
  const chatWeight = totalWeight - (browser < 0 ? 0 : weights[browser]!)
  const desired = columns.map((column, i) => column === 'browser' ? browserDesired
    : column === 'east' ? preferred(input.eastWidth, Math.max(0, available - browserDesired) * weights[i]! / chatWeight) : 0)
  desired[0] = Math.max(minimums[0]!, available - desired.slice(1).reduce((a, b) => a + b, 0))
  const widths = desired.map((value, i) => Math.max(minimums[i]!, value))
  const extra = widths.map((value, i) => value - minimums[i]!)
  const extraTotal = extra.reduce((a, b) => a + b, 0)
  const budget = available - minimumTotal
  if (extraTotal > budget) widths.forEach((_, i) => { widths[i] = minimums[i]! + extra[i]! * budget / extraTotal })
  else widths[0]! += budget - extraTotal
  return { columns, widths, minimums }
}

/** Clear east width when the side panel closes so two chat columns rebalance evenly. */
export function eastWidthOnSidePanelClose(input: {
  hadSidePanel: boolean; sidePanelOpen: boolean; hasEastColumn: boolean; eastWidth: number | null
}): number | null | undefined {
  if (input.hadSidePanel && !input.sidePanelOpen && input.hasEastColumn && input.eastWidth !== null) return null
  return undefined
}

export function resizeColumns(layout: ColumnLayout, divider: number, delta: number): number[] {
  const widths = [...layout.widths]
  const shift = Math.max(layout.minimums[divider]! - widths[divider]!,
    Math.min(widths[divider + 1]! - layout.minimums[divider + 1]!, delta))
  widths[divider]! += shift
  widths[divider + 1]! -= shift
  return widths
}
