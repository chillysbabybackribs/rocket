import type { ProviderId } from '../../../shared/types.ts'
import claude from '../assets/providers/claude.svg'
import codex from '../assets/providers/codex.svg'
import codexMark from '../assets/providers/codex-mark.svg'
import cursor from '../assets/providers/cursor.svg'
import antigravity from '../assets/providers/antigravity.svg'

// Each provider's own mark in its own colours (assets/providers/SOURCE.txt says where they come
// from). They are drawn as images rather than inline SVG: Codex's gradient and Antigravity's mask
// and blur filters carry ids, which would collide when the same mark is on screen many times.

const LOGOS: Record<ProviderId, string> = { claude, codex, cursor, antigravity }

export function ProviderGlyph({ provider, size = 16, monochrome = false }: { provider: ProviderId; size?: number; monochrome?: boolean }) {
  return <img className="provider-glyph" src={monochrome && provider === 'codex' ? codexMark : LOGOS[provider]} width={size} height={size} alt="" aria-hidden draggable={false} />
}
