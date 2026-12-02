// How the chat header writes a working folder: its name, and dimmer before it where it is, with
// the home folder written ~ (ChatHeader.tsx).

export function folderParts(path: string, home: string): { parent: string; name: string } {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  if (home && trimmed === home.replace(/\/+$/, '')) return { parent: '', name: '~' }
  const shown = home && trimmed.startsWith(`${home.replace(/\/+$/, '')}/`) ? `~${trimmed.slice(home.replace(/\/+$/, '').length)}` : trimmed
  const cut = shown.lastIndexOf('/')
  if (cut < 0 || shown === '/') return { parent: '', name: shown }
  return { parent: shown.slice(0, cut + 1), name: shown.slice(cut + 1) }
}
