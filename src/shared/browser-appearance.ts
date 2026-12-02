// Browser preferences are validated at the process boundary and when reading the profile.
export const BACKGROUNDS = [
  ['Dusk', 'radial-gradient(ellipse at 25% 30%,#514d91,transparent 65%),linear-gradient(130deg,#26213d,#141722)'],
  ['Ocean', 'radial-gradient(ellipse at top left,#287586,transparent 70%),linear-gradient(120deg,#152e43,#101c2a)'],
  ['Forest', 'radial-gradient(ellipse at top,#42695a,transparent 70%),linear-gradient(120deg,#142f28,#111f20)'],
  ['Clay', 'radial-gradient(ellipse at top left,#986952,transparent 70%),linear-gradient(120deg,#4b3335,#221a27)'],
  ['Midnight', 'linear-gradient(135deg,#242631,#111217)'],
  ['Plain', '#202126']
] as const
export const ACCENTS = [['Indigo', '#9190ff'], ['Blue', '#74b7ff'], ['Mint', '#79c5ae'], ['Rose', '#e7a1b6'], ['Amber', '#e4bb76']] as const
export type BrowserAppearance = {
  background: number
  image: string | null
  accent: string
  theme: 'dark' | 'light' | 'system'
  clock: boolean
  note: boolean
  noteText: string
  shortcuts: boolean
  links: { name: string; url: string; x?: number; y?: number }[]
}
export const DEFAULT_APPEARANCE: BrowserAppearance = {
  background: 0, image: null, accent: ACCENTS[0][1], theme: 'dark', shortcuts: true, clock: true, note: true, noteText: '',
  links: [{ name: 'Google', url: 'https://www.google.com/' }, { name: 'YouTube', url: 'https://www.youtube.com/' }]
}
export function normalizeAppearance(value: unknown): BrowserAppearance {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    background: typeof v.background === 'number' && Number.isInteger(v.background) && v.background >= 0 && v.background < BACKGROUNDS.length ? v.background : 0,
    image: typeof v.image === 'string' && v.image.length <= 8_000_000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v.image) ? v.image : null,
    accent: ACCENTS.some(([, color]) => color === v.accent) ? v.accent as string : DEFAULT_APPEARANCE.accent,
    theme: v.theme === 'light' || v.theme === 'system' ? v.theme : 'dark',
    clock: typeof v.clock === 'boolean' ? v.clock : true,
    note: typeof v.note === 'boolean' ? v.note : true,
    noteText: typeof v.noteText === 'string' ? v.noteText.slice(0, 10000) : '',
    shortcuts: typeof v.shortcuts === 'boolean' ? v.shortcuts : true,
    links: Array.isArray(v.links) ? v.links.slice(0, 8).flatMap(link => {
      if (!link || typeof link.url !== 'string') return []
      const name = typeof link.name === 'string' ? link.name.trim().slice(0, 32) : ''
      const x = typeof link.x === 'number' && Number.isFinite(link.x) ? Math.round(link.x) : undefined
      const y = typeof link.y === 'number' && Number.isFinite(link.y) ? Math.round(link.y) : undefined
      try {
        const url = new URL(link.url)
        return /^https?:$/.test(url.protocol) ? [{ name, url: url.href, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) }] : []
      } catch { return [] }
    }) : DEFAULT_APPEARANCE.links.map(link => ({ ...link }))
  }
}
export type NewTabApi = {
  get: () => Promise<BrowserAppearance>
  save: (value: Partial<BrowserAppearance>) => Promise<BrowserAppearance>
  favicon: (url: string) => Promise<string | null>
  onChange: (listener: (value: BrowserAppearance) => void) => () => void
}
