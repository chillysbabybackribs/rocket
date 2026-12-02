// What the browser tools run inside a page. `pageLib` is never called here: its source is sent
// to the page and run in an isolated world (the page's DOM, but none of its JavaScript), where
// it installs `__rocket`. So it must stand alone: no imports, nothing from outside its body.
//
// It turns a page into what a model reads (text with links, the controls with short refs) and
// finds the element a model names: a ref from that reading (`e12`), `text=Sign in`, or a CSS
// selector.

export type DigestOptions = { focus: 'all' | 'text' | 'elements' | 'network'; selector: string | null; max: number | null }

export function pageLib(): void {
  const scope = globalThis as unknown as { __rocket?: unknown }
  if (scope.__rocket) return

  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],'
    + '[role=menuitem],[role=checkbox],[role=radio],[role=combobox],[role=option],[role=switch],[contenteditable=""],[contenteditable=true]'
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'HEAD', 'INPUT', 'SELECT', 'TEXTAREA'])
  const BLOCK = new Set([
    'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'UL', 'OL', 'LI', 'TABLE', 'TR', 'BLOCKQUOTE', 'PRE',
    'FORM', 'FIELDSET', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'SUMMARY', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
  ])

  // A ref remembers what its element was as well as which, so that when a page swaps the element
  // for a new copy (frameworks re-render), the ref can follow it.
  const refs = new Map<string, { el: WeakRef<Element>; tag: string; name: string }>()
  const ids = new WeakMap<Element, string>()
  let seq = 0
  const refOf = (el: Element): string => {
    let id = ids.get(el)
    if (!id) {
      id = `e${++seq}`
      ids.set(el, id)
      refs.set(id, { el: new WeakRef(el), tag: el.tagName, name: '' })
    }
    return id
  }

  // Web components keep their insides in shadow roots, which a selector does not reach; the open
  // ones are searched too, after the tree they hang from (Reddit's search box is one).
  const shadowRoots = (root: ParentNode): ShadowRoot[] => {
    const found: ShadowRoot[] = []
    const collect = (node: ParentNode): void => {
      for (const el of node.querySelectorAll('*')) if (el.shadowRoot) { found.push(el.shadowRoot); collect(el.shadowRoot) }
    }
    const own = (root as Element).shadowRoot
    if (own) { found.push(own); collect(own) }
    collect(root)
    return found
  }
  const deepAll = (selector: string, root: ParentNode = document): Element[] =>
    [root, ...shadowRoots(root)].flatMap((each) => [...each.querySelectorAll(selector)])

  const clean = (value: string | null | undefined, max = 80): string => {
    const text = (value ?? '').replace(/\s+/g, ' ').trim()
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
  }
  const visible = (el: Element): boolean => {
    const box = el.getBoundingClientRect()
    return box.width >= 1 && box.height >= 1 && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }))
  }
  const scrollIfNeeded = (el: Element): void => {
    const box = el.getBoundingClientRect()
    const margin = 2
    const inView = box.bottom > margin && box.top < window.innerHeight - margin
      && box.right > margin && box.left < window.innerWidth - margin
    if (!inView) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  }
  const nameOf = (el: Element): string => {
    const field = el as HTMLInputElement
    const home = el.getRootNode() as Document | ShadowRoot
    const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => home.getElementById?.(id)?.textContent ?? '').join(' ')
    const label = field.labels?.[0]?.innerText ?? el.closest('label')?.innerText
    const button = el.tagName === 'INPUT' && /^(submit|button|reset)$/.test(field.type) ? field.value : ''
    return clean(el.getAttribute('aria-label') || labelled || button || label || field.placeholder || (el as HTMLElement).innerText
      || el.getAttribute('title') || el.querySelector('img[alt]')?.getAttribute('alt') || el.getAttribute('name'))
  }
  /** A link's address as short as it can be said; a very long one is given as the link's ref instead. */
  const link = (el: HTMLAnchorElement): string => {
    let href = el.href
    try {
      const url = new URL(href)
      if (url.origin === location.origin) href = url.pathname + url.search + url.hash
    } catch {
      // Left as written.
    }
    return href.length > 110 ? refOf(el) : href
  }

  /** The address the page is actually showing, including common lazy-image attributes. */
  const imageSource = (el: Element): string => {
    const image = el as HTMLImageElement
    const raw = image.currentSrc || image.getAttribute('src') || image.getAttribute('data-src')
      || image.getAttribute('data-lazy-src') || image.getAttribute('data-original')
      || image.getAttribute('srcset')?.split(',')[0]?.trim().split(/\s+/)[0] || ''
    if (!raw) return ''
    try { return new URL(raw, location.href).href } catch { return raw }
  }

  // `glance` is the default read's short look at the text; anything else that stops early does
  // so only because the model asked for a max. Either way the cut is said, never silent.
  const readText = (root: Element, max: number, glance = false): string => {
    const out: string[] = []
    let kept = 0
    let total = 0
    const push = (text: string): void => {
      total += text.length
      if (kept < max) {
        out.push(text)
        kept += text.length
      }
    }
    const walk = (node: Node): void => {
      if (node.nodeType === 3) return push((node.nodeValue ?? '').replace(/\s+/g, ' '))
      if (node.nodeType !== 1) return
      const el = node as HTMLElement
      const tag = el.tagName.toUpperCase()
      if (SKIP.has(tag) || el.getAttribute('aria-hidden') === 'true') return
      // A `display: contents` element has no box, so it reads as invisible; its children decide (MDN's main).
      if (el.checkVisibility && !el.checkVisibility() && getComputedStyle(el).display !== 'contents') return
      if (tag === 'BR') return push('\n')
      if (tag === 'IMG') {
        const alt = clean(el.getAttribute('alt'))
        const source = imageSource(el)
        if (!source) return alt ? push(`![${alt}]`) : undefined
        return push(`![${alt || 'image'}](${source})`)
      }
      if (tag === 'A' && el.hasAttribute('href')) {
        const image = el.querySelector('img')
        const label = clean(el.innerText || image?.getAttribute('alt'), 160)
        const source = image ? imageSource(image) : ''
        if (!label && !source) return undefined
        push(label ? `[${label}](${link(el as HTMLAnchorElement)}) ` : `[image](${link(el as HTMLAnchorElement)}) `)
        if (source) push(`[image source: ${source}] `)
        return
      }
      const heading = /^H([1-6])$/.exec(tag)
      const block = BLOCK.has(tag)
      if (block) push('\n')
      if (heading) push(`${'#'.repeat(Number(heading[1]))} `)
      const at = { out: out.length, kept, total }
      if (tag === 'LI') push('- ')
      const before = total
      for (const child of el.childNodes) walk(child)
      if (el.shadowRoot) for (const child of el.shadowRoot.childNodes) walk(child)
      // An icon-only menu item says nothing; its bullet would be noise (Wikipedia's tools menu).
      if (tag === 'LI' && !out.slice(at.out + 1).join('').trim()) {
        out.length = at.out
        kept = at.kept
        total = at.total
        return
      }
      // Layout tables are full of empty cells; only one that said something gets a divider.
      if ((tag === 'TD' || tag === 'TH') && total > before && el.nextElementSibling) push(' | ')
      if (block) push('\n')
    }
    walk(root)
    const text = out.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    return total > kept ? `${text}\n[… ${total - kept} more characters${glance ? ': read with focus "text" for all of it' : ': omit max to read all of it'}, or pass a selector to narrow]` : text
  }

  const describe = (el: Element): string => {
    const field = el as HTMLInputElement
    const tag = el.tagName.toLowerCase()
    const kind = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? `input[${field.type}]` : tag)
    const name = nameOf(el)
    refs.get(refOf(el))!.name = name
    let line = `${refOf(el)} ${kind} "${name}"`
    if (tag === 'a') {
      const href = link(el as HTMLAnchorElement)
      if (href !== refOf(el)) line += ` → ${href}`
    } else if (tag === 'select') {
      const select = el as HTMLSelectElement
      line += ` = "${clean(select.selectedOptions[0]?.label, 40)}" of: ${[...select.options].slice(0, 15).map((option) => clean(option.label, 30)).join(', ')}`
    } else if (tag === 'input' || tag === 'textarea') {
      if (field.type === 'checkbox' || field.type === 'radio') line += field.checked ? ' [checked]' : ''
      else if (field.type === 'password') line += field.value ? ' = (filled)' : ''
      else if (field.value && !/^(submit|button|reset)$/.test(field.type)) line += ` = "${clean(field.value, 60)}"`
    }
    if (field.disabled || el.getAttribute('aria-disabled') === 'true') line += ' [disabled]'
    return line
  }

  const readElements = (root: ParentNode, max: number, links: boolean): string => {
    const all = deepAll(INTERACTIVE, root).filter((el) => (links || el.tagName !== 'A') && visible(el))
    // When there is not room for everything, a form's controls matter more than one more link.
    const controls = all.filter((el) => el.tagName !== 'A')
    const keep = new Set(controls.slice(0, max))
    for (const el of all) if (keep.size < max) keep.add(el)
    const lines = all.filter((el) => keep.has(el)).map(describe)
    if (all.length > keep.size) lines.push(`[… ${all.length - keep.size} more${links ? ': omit max to list all of them' : ': focus "elements" lists all of them'}, or pass a selector to narrow]`)
    return lines.join('\n')
  }

  const find = (target: string): Element => {
    if (/^e\d+$/.test(target)) {
      const known = refs.get(target)
      const el = known?.el.deref()
      if (el?.isConnected) return el
      // Gone, but if exactly one element is now what that one was, it is the same control re-rendered.
      const heirs = known?.name
        ? deepAll(INTERACTIVE).filter((entry) => entry.tagName === known.tag && visible(entry) && nameOf(entry) === known.name)
        : []
      if (known && heirs.length === 1) {
        known.el = new WeakRef(heirs[0]!)
        ids.set(heirs[0]!, target)
        return heirs[0]!
      }
      throw new Error(`${target} is no longer on the page. Read the page again for current refs.`)
    }
    if (target.startsWith('text=')) {
      const want = target.slice(5).trim().toLowerCase()
      const pool = deepAll(INTERACTIVE).filter(visible)
      const named = pool.find((el) => nameOf(el).toLowerCase() === want) ?? pool.find((el) => nameOf(el).toLowerCase().includes(want))
      if (named) return named
      for (const root of [document.body, ...shadowRoots(document)]) {
        if (!root) continue
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement
          if (parent && (node.nodeValue ?? '').toLowerCase().includes(want) && visible(parent)) return parent
        }
      }
      throw new Error(`Nothing on the page says "${target.slice(5).trim()}".`)
    }
    let matches: Element[]
    try {
      matches = [...document.querySelectorAll(target)]
    } catch {
      throw new Error(`"${target}" is not a ref (e12), a text= target, or a valid CSS selector.`)
    }
    // A component's host often matches but has no box of its own; what shows is inside it.
    if (!matches.some(visible)) matches.push(...shadowRoots(document).flatMap((root) => [...root.querySelectorAll(target)]))
    const el = matches.find(visible) ?? matches[0]
    if (!el) throw new Error(`No element matches ${target}.`)
    return el
  }

  scope.__rocket = {
    /** Pin a ref from an accessibility snapshot onto a live element (main process resolves the node). */
    pinRef(id: string, el: Element): boolean {
      if (!/^e\d+$/.test(id) || !el?.isConnected) return false
      const name = nameOf(el)
      ids.set(el, id)
      refs.set(id, { el: new WeakRef(el), tag: el.tagName, name })
      const n = Number(id.slice(1))
      if (n > seq) seq = n
      return true
    },
    digest(options: DigestOptions): string {
      const chosen = options.selector ? find(options.selector) : null
      // A page's main region, when it has a real one, is what is worth reading first.
      const main = document.querySelector('main,[role=main]') as HTMLElement | null
      const narrowed = !chosen && main && main.innerText.length > 600
      const root = chosen ?? (narrowed ? main : document.body)
      if (!root) return '(The page has no content yet.)'
      const parts: string[] = []
      if (options.focus !== 'elements') {
        // The default read is a glance so the controls stay near the top; focus text reads it all.
        const glance = options.focus !== 'text' && options.max == null
        parts.push(readText(root, options.max ?? (glance ? 6_000 : Infinity), glance) || '(No readable text.)')
        if (narrowed) parts.push('(Text is the page\'s main region; selector "body" reads all of it.)')
      }
      if (options.focus !== 'text') {
        const everything = options.focus === 'elements'
        const elements = readElements(chosen ?? document, everything ? options.max ?? Infinity : 40, everything)
        if (elements) parts.push(`${everything ? '## Elements' : '## Controls'}\n${elements}`)
      }
      return parts.join('\n\n')
    },
    /** Bring the element into view and say where its middle is, in viewport pixels. */
    locate(target: string): { x: number; y: number } {
      const el = find(target)
      scrollIfNeeded(el)
      const box = el.getBoundingClientRect()
      if (box.width < 1 || box.height < 1) throw new Error(`${target} is on the page but not visible.`)
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    },
    /** The element itself, scrolled into view if it shows at all; hidden ones (a file input) too. */
    element(target: string): Element {
      const el = find(target)
      if (visible(el)) scrollIfNeeded(el)
      return el
    },
    /** The element's box in viewport CSS pixels, scrolled into view. */
    box(target: string): { x: number; y: number; width: number; height: number } {
      const el = find(target)
      scrollIfNeeded(el)
      const box = el.getBoundingClientRect()
      return { x: box.left, y: box.top, width: box.width, height: box.height }
    },
    has(target: string): boolean {
      try {
        return visible(find(target))
      } catch {
        return false
      }
    },
    /** Get a field ready for typing over what it holds. A select is set outright, and says so. */
    focus(target: string, value: string): 'typed' | 'set' {
      const el = find(target) as HTMLElement
      scrollIfNeeded(el)
      if (el instanceof HTMLSelectElement) {
        const want = value.trim().toLowerCase()
        const option = [...el.options].find((entry) => entry.value === value || entry.label.trim().toLowerCase() === want)
        if (!option) throw new Error(`${target} has no option "${value}". Options: ${[...el.options].map((entry) => entry.label.trim()).join(', ')}`)
        el.value = option.value
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return 'set'
      }
      if (el instanceof HTMLInputElement && /^(checkbox|radio|file|submit|button)$/.test(el.type)) {
        throw new Error(`${target} is a ${el.type} input; click it instead of filling it.`)
      }
      el.focus()
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select()
      else if (el.isContentEditable) getSelection()?.selectAllChildren(el)
      else throw new Error(`${target} is not something that can be typed into.`)
      return 'typed'
    },
    /** Set-of-Marks: where the visible controls' ref badges go on a screenshot (the page is not touched). */
    somMarkers(max = 40): { markers: { ref: string; left: number; top: number }[]; viewportWidth: number } {
      const onScreen = (el: Element): boolean => {
        const box = el.getBoundingClientRect()
        return box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth
      }
      const markers = deepAll(INTERACTIVE).filter((el) => visible(el) && onScreen(el)).slice(0, max).map((el) => {
        const box = el.getBoundingClientRect()
        return { ref: refOf(el), left: Math.max(0, box.left), top: Math.max(0, box.top) }
      })
      return { markers, viewportWidth: window.innerWidth }
    }
  }
}

/** The library as an expression a page can be asked to evaluate. */
export const PAGE_LIB = `(${pageLib.toString()})()`
