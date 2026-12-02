import type { Item, ProviderId, Turn, TurnTokens } from '../shared/types.ts'
import { screenshotPaths } from '../shared/screenshots.ts'
import { describeTokens } from './journal.ts'

/** How long a turn took to show something, measured from the moment the message was sent, and what it cost. */
export type TurnTiming = {
  chatId: string
  provider: ProviderId
  model: string | null
  status: Turn['status']
  /** Why a failed turn failed. */
  error: string | null
  /** To the provider's first sign of life: a session, a model, an item. */
  firstEventMs: number | null
  /** To the first reasoning or reply text the user could read. */
  firstTextMs: number | null
  /** To the moment the app finished building what the provider is told (workspace, handoff, attachments). */
  contextMs: number | null
  totalMs: number
  tokens: TurnTokens | null
}

export function describeTiming(timing: TurnTiming): string {
  const ms = (value: number | null): string => (value === null ? 'none' : `${Math.round(value)}ms`)
  return `turn ${timing.provider}${timing.model ? ` (${timing.model})` : ''} ${timing.status}: `
    + `context ${ms(timing.contextMs)}, first event ${ms(timing.firstEventMs)}, first text ${ms(timing.firstTextMs)}, total ${(timing.totalMs / 1000).toFixed(1)}s`
    + (timing.tokens ? `; ${describeTokens(timing.tokens)}` : '')
}


/**
 * What a provider is told with words the user added mid-turn. Without the second sentence a
 * model stops to say "Got it", which the user does not want.
 */
export function steerText(text: string): string {
  return `[The user sent this while you were working. Take it into account from here on and carry on with the task; do not stop to acknowledge it.]\n\n${text}`
}


export const EMPTY_REPLY_RECOVERY = 'The previous attempt ended without a user-facing reply. Continue the task now with the available tools and give the user the best concrete result you can. If something is blocked, explain the block and provide the most useful fallback.'
export const EMPTY_REPLY_ERROR = 'The provider ended without a user-facing reply after an automatic recovery attempt. Send the request again or choose another provider.'
export const EMPTY_UNPROMPTED_ERROR = 'The provider completed background work without a user-facing reply. Check the chat and send a follow-up if you still need a result.'

/** A completed provider turn is not useful unless it left something the user can act on. */
export function hasUserFacingOutput(items: Iterable<Item>): boolean {
  return [...items].some((item) =>
    (item.type === 'assistant' && item.text.trim().length > 0)
    || item.type === 'presentation'
    || item.type === 'question'
    || (item.type === 'image' && item.status !== 'generating')
    || (item.type === 'notice' && item.tone === 'error'))
}


/** Markdown's emphasis, code and heading marks taken off, for a reply shown as one plain line. */
export function plainText(markdown: string): string {
  return markdown.replace(/\*\*|__|`+/g, '').replace(/(^|\n)\s{0,3}(#{1,6}|>)\s+/g, '$1')
}

/**
 * A finished tool call as a page for the window carries it: without its output, which is most of
 * a long chat's bytes and shows only when the step is opened. `outputLength` says there is some.
 */
export function withoutOutput(item: Item): Item {
  return item.type === 'tool' && item.status !== 'running' && item.output.length > 0
    ? { ...item, screenshots: screenshotPaths(item), output: '', outputLength: item.output.length }
    : item
}

/**
 * A tool call's start and finish, stamped by the host the first time it sees each. Adapters do not
 * time their own calls, so the same clock covers every provider; a call that finished keeps the
 * finish it first had, even if a later report repeats the status.
 */
export function timedTool(before: Item | undefined, item: Extract<Item, { type: 'tool' }>, now: number): Item {
  const prior = before?.type === 'tool' ? before : undefined
  const startedAt = prior?.startedAt ?? now
  const endedAt = item.status === 'running' ? undefined : (prior?.endedAt ?? now)
  return { ...item, startedAt, ...(endedAt === undefined ? {} : { endedAt }) }
}
