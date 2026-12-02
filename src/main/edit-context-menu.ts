import {
  Menu, clipboard,
  type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents
} from 'electron'
import { planGoogleImageSearch } from '../shared/google-image-search.ts'

export type EditContextMenuOptions = {
  /** Opens a web search for the current selection (browser tab, etc.). */
  onSearch?: (query: string) => void
  /** Opens a URL in the embedded browser (image search, etc.). */
  openTab?: (url: string) => void
  /** When false, skip copy-link (the browser menu adds its own link items). */
  links?: boolean
  /** Browser pages can open the image itself in a new tab. */
  openImageInTab?: boolean
}

export function runGoogleImageSearch(
  contents: WebContents,
  params: ContextMenuParams,
  openTab: (url: string) => void
): void {
  const plan = planGoogleImageSearch(params.srcURL)
  if (plan.needsClipboard) contents.copyImageAt(params.x, params.y)
  openTab(plan.url)
}

function imageContextMenuItems(
  contents: WebContents,
  params: ContextMenuParams,
  options: EditContextMenuOptions
): MenuItemConstructorOptions[] {
  const openTab = options.openTab
  if (!openTab) return []
  const items: MenuItemConstructorOptions[] = []
  if (options.openImageInTab && params.srcURL) {
    items.push({ label: 'Open image in new tab', click: () => openTab(params.srcURL) })
  }
  items.push(
    { label: 'Copy image', click: () => contents.copyImageAt(params.x, params.y) },
    ...(params.srcURL ? [{ label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) } satisfies MenuItemConstructorOptions] : []),
    { label: 'Search image on Google', click: () => runGoogleImageSearch(contents, params, openTab) },
    { type: 'separator' }
  )
  return items
}

/** Cut, copy, paste, and selection items shared by the shell and browser page menus. */
export function editContextMenuItems(
  contents: WebContents,
  params: ContextMenuParams,
  options: EditContextMenuOptions = {}
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []

  if (params.mediaType === 'image') items.push(...imageContextMenuItems(contents, params, options))

  const selection = params.selectionText.trim()

  if (params.linkURL && options.links !== false) {
    items.push(
      { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' }
    )
  }

  if (params.isEditable) {
    items.push(
      { label: 'Cut', role: 'cut', enabled: params.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: params.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste },
      { label: 'Select All', role: 'selectAll', enabled: params.editFlags.canSelectAll }
    )
  } else if (selection) {
    items.push({ role: 'copy' })
    if (options.onSearch) {
      const shown = selection.length > 30 ? `${selection.slice(0, 30)}…` : selection
      items.push({
        label: `Search Google for “${shown}”`,
        click: () => options.onSearch!(selection)
      })
    }
  }

  return items
}

export function popupEditContextMenu(
  window: BrowserWindow,
  contents: WebContents,
  params: ContextMenuParams,
  prefix: MenuItemConstructorOptions[] = [],
  options: EditContextMenuOptions = {}
): void {
  const items = [...prefix, ...editContextMenuItems(contents, params, options)]
  items.push({ type: 'separator' }, { label: 'Inspect', click: () => contents.inspectElement(params.x, params.y) })
  Menu.buildFromTemplate(items).popup({ window })
}
