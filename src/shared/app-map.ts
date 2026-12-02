// The app is finite. This map names every place the shell can show and every action a model can
// take there, so a model navigates by name instead of searching a screenshot for a button. The
// renderer's dispatcher (`src/renderer/src/app-map.ts`) implements every entry and the app's own
// buttons go through the same dispatcher, so what a model does and what a click does is one path.
// The host uses this map in workspace context for models that need place and action names.
// Typing the dispatcher's tables with these names makes the typecheck fail on a missing entry.

/** A parameter's name and what it takes. */
export type ParamSpec = Record<string, string>

export type PlaceSpec = {
  description: string
  /** The component that renders it, for a model that has to change how it looks. */
  file: string
  params?: ParamSpec
}

export type ActionSpec = {
  description: string
  params?: ParamSpec
  /** The place the action belongs to; the dispatcher goes there first when it is not shown. */
  place?: PlaceName
}

export const PLACES = {
  chat: { description: 'The chat panes alone; the side panel closes and the chat takes the width.', file: 'src/renderer/src/App.tsx' },
  browser: { description: 'The built-in browser in the side panel.', file: 'src/renderer/src/components/BrowserPanel.tsx' },
  tools: {
    description: 'The tool-usage report: calls, failures and prompt cost per tool since the last reset.',
    file: 'src/renderer/src/components/ToolsPanel.tsx'
  },
  library: {
    description: 'The library: every file the chats attached, downloaded, wrote as plans, opened or generated. Given filters replace the shown ones.',
    file: 'src/renderer/src/components/LibraryPanel.tsx',
    params: {
      source: 'attachment, download, plan, opened or generated',
      kind: 'pdf, markdown, text, image, office or other',
      chat: 'chat id',
      added: 'today, yesterday, week or older',
      q: 'words to search for',
      view: '"grid" or "list"'
    }
  }
} satisfies Record<string, PlaceSpec>

export type PlaceName = keyof typeof PLACES

export const ACTIONS = {
  'phone.setup': { description: 'Open remote control setup for the selected existing chat.', params: { pane: 'pane index, default the focused one' } },
  'phone.enable': { description: 'Enable incoming phone messages using the open setup form.' },
  'phone.disable': { description: 'Stop remote intake; an already running model turn continues.' },
  'phone.close': { description: 'Close remote control setup.' },
  'browser.home': { description: 'Open Home in the current browser tab.', place: 'browser' },
  'browser.customize': { description: 'Open the new tab page with browser appearance settings.', place: 'browser' },
  'pane.focus': { description: 'Give a chat pane the focus.', params: { pane: 'pane index, from 0' } },
  'pane.add': { description: 'Add a chat pane showing the new-chat screen, and give it the focus.', params: { after: 'pane index to add after, default the focused one', column: 'main or east, default the same column as after' } },
  'pane.move': { description: 'Move a chat pane to the main column (left of the side panel) or the east column (right of it).', params: { pane: 'pane index (required)', column: 'main or east (required)' } },
  'pane.close': { description: 'Close a chat pane; the only pane cannot close.', params: { pane: 'pane index' } },
  'chat.open': { description: 'Show a chat in a pane.', params: { chatId: 'chat id (required)', pane: 'pane index, default the focused one' } },
  'chat.new': { description: 'Show the new-chat screen in a pane.', params: { pane: 'pane index, default the focused one' } },
  'composer.orchestrate': { description: 'Turn Orchestrate on or off for a pane\'s chat (the picked model plans and hands work to cheaper workers); it stays set for that chat.', params: { on: 'true or false (required)', pane: 'pane index, default the focused one' } },
  'composer.effort': { description: 'Set the effort a pane\'s next messages run at, from the levels its picked model reports (the effort rail beside the model picker); kept for that chat.', params: { level: 'a level the model offers (low, medium, high, xhigh, max, ultra…), or default (required)', pane: 'pane index, default the focused one' } },
  'library.clear': { description: 'Clear the library\'s filters and search.', place: 'library' },
  'library.open': { description: 'Open a library file in the side panel; closing it returns to the library.', params: { id: 'file id (required)' }, place: 'library' },
  'library.delete': { description: 'Remove a file from the library shelf; the file on disk stays, and opening or re-indexing can bring path-based files back.', params: { id: 'file id (required)' }, place: 'library' }
} satisfies Record<string, ActionSpec>

export type ActionName = keyof typeof ACTIONS

function paramsText(params: ParamSpec | undefined): string {
  if (!params) return ''
  return ` {${Object.entries(params).map(([name, what]) => `${name}: ${what}`).join('; ')}}`
}

/** The map as a model reads it: one line per place and per action. */
export function describeMap(): string {
  const places = Object.entries(PLACES as Record<string, PlaceSpec>).map(([name, spec]) => `- ${name}${paramsText(spec.params)} — ${spec.description} [${spec.file}]`)
  const actions = Object.entries(ACTIONS as Record<string, ActionSpec>).map(([name, spec]) => `- ${name}${paramsText(spec.params)} — ${spec.description}`)
  return `Places (go):\n${places.join('\n')}\nActions (act):\n${actions.join('\n')}`
}

export function isPlace(name: unknown): name is PlaceName {
  return typeof name === 'string' && Object.hasOwn(PLACES, name)
}

export function isAction(name: unknown): name is ActionName {
  return typeof name === 'string' && Object.hasOwn(ACTIONS, name)
}
