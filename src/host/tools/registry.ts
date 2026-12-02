import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { retiredToolMessage } from '../../shared/tool-settings.ts'
import type { ProviderId } from '../../shared/types.ts'
import { messageOf } from '../json.ts'

// The app's own tools. A tool is a name, a schema and a handler; it knows nothing about how a
// provider reaches it. Every provider sees the same list, fixed for the life of the app, so a
// session's tool set never changes under it.
//
// Tools return everything they found; none cuts its own result. A text longer than SPILL_AT goes
// to a file instead of into the conversation, and the model gets its head, an outline of the
// headings further on, and the path to read or grep. A cut result is worse than a long one: the
// model believes it saw the whole page or transcript and builds on the gap.

/** Who is calling. `chatId` is null when the provider's session could not be tied to one chat. */
export type ToolContext = { provider: ProviderId; chatId: string | null }

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export type ToolResult = { content: ToolContent[]; isError?: boolean; structuredContent?: { error?: ToolFailure } }

export type ToolFailure = { code: string; origin: 'validation' | 'runner' | 'operation' | 'script' | 'tool'; message: string }
export type ObservedResult = ToolResult & { structuredContent?: { error?: ToolFailure } }
export type ToolObserver = {
  start: (name: string, tool: Tool | undefined, args: Record<string, unknown>, context: ToolContext) => unknown
  finish: (id: unknown, result: ObservedResult) => void
}

export function failureResult(code: string, message: string, origin: ToolFailure['origin'] = 'validation'): ObservedResult {
  return { ...textResult(message), isError: true, structuredContent: { error: { code, origin, message } } }
}

export type Tool = {
  version?: number
  name: string
  description: string
  /** JSON Schema for the arguments object. */
  inputSchema: Record<string, unknown>
  run: (args: Record<string, unknown>, context: ToolContext) => ToolResult | Promise<ToolResult>
}

/** What the tool-usage report needs of a tool: its name, version and how much prompt its description costs. */
export type ToolListing = Pick<Tool, 'name' | 'description' | 'inputSchema' | 'version'>

export function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] }
}

/** Text parts longer than this are saved to a file rather than sent whole. */
export const SPILL_AT = 16_000
const HEAD_CHARS = 4_000
const OUTLINE_LINES = 60

/**
 * Save a long text and return what the model reads instead: the head (ended at a line break),
 * the headings after it with their line numbers, and where the whole of it is. If the file cannot
 * be written the text is returned whole, never cut.
 */
export function spillText(text: string, dir: string, tool: string): string {
  let file: string
  try {
    mkdirSync(dir, { recursive: true })
    const json = /^\s*[[{]/.test(text) && (() => { try { JSON.parse(text); return true } catch { return false } })()
    file = join(dir, `${tool}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.${json ? 'json' : 'txt'}`)
    writeFileSync(file, text, { mode: 0o600 })
  } catch { return text }
  return previewOf(text, file)
}

/** What a model reads of a long text already saved at `file`. */
export function previewOf(text: string, file: string): string {
  const lines = text.split('\n')
  const cut = text.lastIndexOf('\n', HEAD_CHARS)
  const head = text.slice(0, cut > HEAD_CHARS / 2 ? cut : HEAD_CHARS)
  const shown = head.split('\n').length
  const headings = lines.map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line, number }) => number > shown && /^#{1,4} \S/.test(line))
  const outline = headings.slice(0, OUTLINE_LINES).map(({ line, number }) => `${number}: ${line.slice(0, 120)}`)
  if (headings.length > OUTLINE_LINES) outline.push(`(${headings.length - OUTLINE_LINES} more headings)`)
  return [
    head,
    '',
    `[The result is ${text.length} characters in ${lines.length} lines; lines 1–${shown} are above. Nothing was cut: all of it is saved at ${file}. Grep or read the lines you need with your file tools, or web_read {path, offset}.]`,
    ...(outline.length ? ['Headings further on (line: heading):', ...outline] : [])
  ].join('\n')
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>()

  /**
   * `onFailure` hears every failed call, so the app can remember what its tools got wrong.
   * `resultsDir` is where oversized results are saved, one folder per chat; without it results
   * are passed on whole.
   */
  constructor(
    private readonly onFailure: (name: string, message: string, context: ToolContext) => void = () => {},
    private readonly observer?: ToolObserver,
    private readonly resultsDir?: string
  ) {}

  add(...tools: Tool[]): this {
    for (const tool of tools) this.tools.set(tool.name, tool)
    return this
  }

  list(): Tool[] {
    return [...this.tools.values()]
  }

  /** Run a tool. A failure is a result the model can read, never a thrown error. */
  async call(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const tool = this.tools.get(name)
    let id: unknown
    try { id = this.observer?.start(name, tool, args, context) } catch { /* Recording cannot prevent execution. */ }
    let result: ObservedResult
    try {
      result = tool ? await tool.run(args, context) : failureResult('UNKNOWN_TOOL', retiredToolMessage(name) ?? `There is no tool named ${name}.`)
    } catch (error) {
      result = failureResult('TOOL_EXCEPTION', messageOf(error), 'tool')
    }
    if (this.resultsDir && result.content.some((part) => part.type === 'text' && part.text.length > SPILL_AT)) {
      const dir = join(this.resultsDir, context.chatId ?? 'shared')
      result = { ...result, content: result.content.map((part) => part.type === 'text' && part.text.length > SPILL_AT ? { type: 'text' as const, text: spillText(part.text, dir, name) } : part) }
    }
    try { this.observer?.finish(id, result) } catch { /* Recording cannot change the outcome. */ }
    if (result.isError) {
      try { this.onFailure(name, result.structuredContent?.error?.message ?? result.content.map(part => part.type === 'text' ? part.text : '').join(' ').trim(), context) } catch { /* Diagnostics are best effort too. */ }
    }
    return result
  }
}
