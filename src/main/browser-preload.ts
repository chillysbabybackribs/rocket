// Chrome's "Preload pages", as far as Electron allows. Electron 44 runs speculation-rules prefetch
// but not prerender (a prerender rule falls back to a prefetch; verified 2026-10-21), so every page
// gets a prefetch rule: a same-site link the pointer rests on for 200 ms, or presses, is fetched
// before the click lands. Chrome does this itself; here the rule is put into each top document from
// an isolated world, and a page's CSP is given 'inline-speculation-rules' so strict sites accept it.

// Links that change state on a plain GET (sign-out) or open elsewhere are never fetched early.
const SKIP = '[href*="logout" i], [href*="log-out" i], [href*="signout" i], [href*="sign-out" i], [href*="logoff" i], [download], [target="_blank"]'

export const PRELOAD_RULES = JSON.stringify({
  prefetch: [{ where: { and: [{ href_matches: '/*' }, { not: { selector_matches: SKIP } }] }, eagerness: 'moderate' }]
})

export const PRELOAD_SCRIPT = `(() => {
  if (window.top !== window) return
  const add = () => {
    const rules = document.createElement('script')
    rules.type = 'speculationrules'
    rules.textContent = ${JSON.stringify(PRELOAD_RULES)}
    ;(document.head || document.documentElement).append(rules)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add, { once: true })
  else add()
})()`

const KEYWORD = "'inline-speculation-rules'"

/**
 * A Content-Security-Policy value that also accepts inline speculation rules, and nothing else
 * new. A policy without script-src or default-src already allows them.
 */
export function allowSpeculationRules(value: string): string {
  return value.split(',').map((policy) => {
    const directives = policy.split(';').map((d) => d.trim()).filter(Boolean)
    const named = (name: string) => directives.findIndex((d) => d.toLowerCase().split(/\s+/)[0] === name)
    let scripts = false
    for (const name of ['script-src-elem', 'script-src']) {
      const at = named(name)
      if (at < 0) continue
      scripts = true
      if (!directives[at].includes(KEYWORD)) directives[at] += ` ${KEYWORD}`
    }
    const fallback = named('default-src')
    if (!scripts && fallback >= 0) directives.push(`script-src${directives[fallback].slice('default-src'.length)} ${KEYWORD}`)
    return directives.join('; ')
  }).join(', ')
}
