import type { ToolKind } from './types.ts'

// The pictures a running turn shows beside its head line are the images its model looked at or
// saved: a file it read that is an image, or an image path a call printed (`npm run browser --
// shot` prints `"file": "…/browser-results/….png"`). A command that only names an image in its own
// line (convert a.png b.png) is not one; only what it printed counts.

const IMAGE_PATH = /(?:^|[\s"'`(=:])([^\s"'`()<>=:]*\.(?:png|jpe?g|webp))(?!\w|\.\w)/gi

/**
 * The images a tool call looked at or made, as it named them (absolute or relative to the chat's
 * folder), in the order it printed them and each once.
 */
export function screenshotPaths(item: { kind: ToolKind; label: string; output: string; screenshots?: string[] }): string[] {
  if (item.screenshots) return item.screenshots
  if (item.kind === 'read') {
    const label = item.label.trim()
    if (/\.(?:png|jpe?g|webp)$/i.test(label) && !/\s/.test(label)) return [label]
  }
  // A saved file is printed with its folder; a URL's tail (//cdn.example/a.jpg) or a bare name in
  // code (op.png) is not one.
  const found = [...item.output.matchAll(IMAGE_PATH)].map((match) => match[1]!)
    .filter((path) => /[\\/]/.test(path) && !path.startsWith('//'))
  return [...new Set(found)]
}
