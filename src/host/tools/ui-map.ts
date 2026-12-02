import type { MainAgentOp, UiWhere } from '../../shared/types.ts'

// The app shell state: where the shell is, plus which pane the asking chat is in.
// Used by the agent situation context to describe where the agent is.

type Main = (op: MainAgentOp) => Promise<unknown>

/** Where the shell is, plus which pane the asking chat is in. */
export type UiWhereForChat = UiWhere & { yourPane: number | null }

export function whereForChat(where: UiWhere, chatId: string | null, newChat = false): UiWhereForChat {
  let pane = chatId ? where.panes.find((entry) => entry.chatId === chatId) : undefined
  // The renderer creates a chat and sends its first message before the pane on the new-chat
  // screen takes the chat's id, so that turn would otherwise be told its chat is not on screen.
  if (!pane && chatId && newChat) pane = where.panes.find((entry) => entry.index === where.focused && entry.chatId === null)
  return { ...where, yourPane: pane?.index ?? null }
}

/** One line a model reads first: its pane, the side panel and what that panel shows. */
export function describeWhere(where: UiWhereForChat): string {
  const panes = where.panes.length === 1 ? 'one chat pane' : `${where.panes.length} chat panes`
  const self = where.yourPane === null ? null : where.panes.find((pane) => pane.index === where.yourPane)
  const ownCol = self?.column === 'east' ? ', east column' : ''
  const own = where.yourPane === null ? 'this chat is not on screen' : `this chat is pane ${where.yourPane} (ui.pane(${where.yourPane}))${ownCol}`
  const others = where.panes.filter((pane) => pane.index !== where.yourPane).map((pane) => {
    const place = pane.column === 'east' ? ', east column' : ''
    return `pane ${pane.index}: ${pane.title}${place}${pane.running ? ', running' : ''}`
  })
  let side: string
  if (where.side === 'chat') side = 'no side panel'
  else if (where.side === 'browser') side = 'the browser is open beside the chat'
  else if (where.side === 'artifact') side = `an artifact panel is open${where.artifact?.path ? ` (${where.artifact.path})` : ''}`
  else if (where.side === 'tools') side = 'the tool-usage report is open beside the chat'
  else if (where.side === 'library') {
    const library = where.library
    const filters = library ? Object.entries(library.filters).map(([name, value]) => `${name} ${value}`).join(', ') : ''
    side = library ? `the library is open beside the chat (${library.view}, ${library.shown} of ${library.total} files${filters ? `, filtered by ${filters}` : ''})` : 'the library is open beside the chat'
  }
  else side = `${where.side} is open beside the chat`
  return `Where you are: ${panes}, ${own}${others.length ? ` (${others.join('; ')})` : ''}; ${side}.`
}

export async function askWhere(main: Main, chatId: string | null, newChat = false): Promise<UiWhereForChat> {
  return whereForChat(await main({ op: 'uiMap', call: 'where' }) as UiWhere, chatId, newChat)
}
