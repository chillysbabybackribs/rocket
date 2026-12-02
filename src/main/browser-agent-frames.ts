import { existsSync } from 'node:fs'
import type { WebFrameMain } from 'electron'
import type { BrowserAgentOp, MouseButton, PointerSpot } from '../shared/types.ts'
import { filterReadByQuery, digestMaxFor } from './browser-a11y.ts'
import { type DigestOptions, PAGE_LIB } from './browser-page-lib.ts'
import type { Attached } from './browser-agent-state.ts'
import { clip, frameOwnerBox, modifierBits } from './browser-agent-helpers.ts'
import type { TabHandle } from './browser-pane.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
type Viewport = { x: number; y: number; width: number; height: number; contentWidth: number; contentHeight: number }
type FrameDependencies = {
  attach: (tab: TabHandle) => Promise<Attached>
  send: (tab: TabHandle, method: string, params?: Record<string, unknown>) => Promise<unknown>
  evaluate: (tab: TabHandle, expression: string, isolated: boolean) => Promise<unknown>
  settle: (tab: TabHandle) => Promise<void>
  locate: (tab: TabHandle, target: string, retry?: boolean, frame?: WebFrameMain | null) => Promise<{ x: number; y: number }>
  viewport: (tab: TabHandle) => Promise<Viewport>
  click: (tab: TabHandle, target: string, frame?: WebFrameMain | null) => Promise<void>
}

export class BrowserAgentFrames {
  constructor(private readonly deps: FrameDependencies) {}

  // ── Frames ──────────────────────────────────────────────────────────

  frameList(tab: TabHandle): Array<{ id: string; url: string; name: string; origin: string; parent: string | null; depth: number }> {
    const main = tab.contents.mainFrame
    const depthOf = (frame: WebFrameMain): number => {
      let depth = 0
      for (let at = frame.parent; at && at !== main; at = at.parent) depth++
      return depth
    }
    return main.framesInSubtree.filter((frame) => frame.parent && !frame.isDestroyed()).map((frame) => ({
      id: `f${frame.frameTreeNodeId}`, url: frame.url, name: frame.name, origin: frame.origin,
      parent: frame.parent && frame.parent !== main ? `f${frame.parent.frameTreeNodeId}` : null,
      depth: depthOf(frame)
    }))
  }

  /** The frame an op names: its id (f12), its name, or a piece of its URL; null for the top document. */
  frameFor(tab: TabHandle, ref: string | null | undefined): WebFrameMain | null {
    if (!ref) return null
    const frames = tab.contents.mainFrame.framesInSubtree.filter((frame) => frame.parent && !frame.isDestroyed())
    const found = frames.find((frame) => `f${frame.frameTreeNodeId}` === ref)
      ?? frames.find((frame) => frame.name && frame.name === ref)
      ?? frames.find((frame) => frame.url.includes(ref))
    if (!found) {
      const list = this.frameList(tab).map((frame) => `${frame.id} ${frame.name ? `"${frame.name}" ` : ''}${clip(frame.url, 100)}`).join('; ')
      throw new Error(`No frame matches "${ref}". Frames: ${list || 'none'}.`)
    }
    return found
  }

  /**
   * JavaScript in a frame's own world, with the page library when `lib`. WebFrameMain loses a
   * thrown error's message, so the code reports its own failure; code that is statements rather
   * than an expression is tried again through an indirect eval.
   */
  async frameEval(frame: WebFrameMain, expression: string, lib: boolean): Promise<unknown> {
    if (frame.isDestroyed()) throw new Error('That frame is gone; list the frames again.')
    const wrap = (body: string): string => `${lib ? `${PAGE_LIB};\n` : ''}(async () => { try { const value = await (${body}\n); `
      + `return { ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) } } `
      + `catch (error) { return { ok: false, error: String(error && error.stack || error) } } })()`
    let answer: { ok: boolean; value?: unknown; error?: string }
    try {
      answer = await frame.executeJavaScript(wrap(expression), true) as typeof answer
    } catch {
      answer = await frame.executeJavaScript(wrap(`(0, eval)(${JSON.stringify(expression)})`), true) as typeof answer
    }
    if (!answer.ok) {
      const detail = answer.error ?? 'The script threw'
      throw new Error(lib ? detail.replace(/^Error: /, '').split('\n')[0]! : detail.split('\n').slice(0, 4).join('\n'))
    }
    return answer.value
  }


  /** Where a frame's viewport starts in the top page's, through every frame above it. */
  private async frameOffset(frame: WebFrameMain): Promise<{ x: number; y: number }> {
    const parent = frame.parent
    if (!parent) return { x: 0, y: 0 }
    const index = parent.frames.findIndex((child) => child.frameTreeNodeId === frame.frameTreeNodeId)
    const at = await parent.executeJavaScript(`(${frameOwnerBox.toString()})(${index}, ${JSON.stringify(frame.name)}, ${JSON.stringify(frame.url)})`, true) as { x: number; y: number } | null
    if (!at) throw new Error(`Could not find where the frame ${frame.url} sits on its page.`)
    const above = await this.frameOffset(parent)
    return { x: at.x + above.x, y: at.y + above.y }
  }

  async readFrame(tab: TabHandle, frame: WebFrameMain, op: Extract<BrowserAgentOp, { op: 'read' }>): Promise<string> {
    const options: DigestOptions = { focus: op.focus === 'a11y' || op.focus === 'network' ? 'all' : op.focus, selector: op.selector, max: digestMaxFor(op.query ?? null, op.max) }
    let body = String(await this.frameEval(frame, `__rocket.digest(${JSON.stringify(options)})`, true))
    if (op.query) body = filterReadByQuery(body, op.query, op.max)
    return `# frame f${frame.frameTreeNodeId}${frame.name ? ` "${frame.name}"` : ''}
${frame.url}  ·  tab ${tab.id}
(Refs here belong to this frame: pass the same frame to click and fill.)

${body}`
  }

  // ── Pointer and files ───────────────────────────────────────────────

  /** A spot in top-page viewport pixels: an element's middle (scrolled into view) or given x/y. */
  async spotOf(tab: TabHandle, frame: WebFrameMain | null, spot: PointerSpot): Promise<{ x: number; y: number }> {
    let point: { x: number; y: number }
    if (spot.target) point = await this.deps.locate(tab, spot.target, true, frame)
    else if (typeof spot.x === 'number' && typeof spot.y === 'number') point = { x: spot.x, y: spot.y }
    else {
      const view = await this.deps.viewport(tab)
      return { x: view.width / 2, y: view.height / 2 }
    }
    if (!frame) return point
    const offset = await this.frameOffset(frame)
    return { x: point.x + offset.x, y: point.y + offset.y }
  }

  async pointer(tab: TabHandle, op: Extract<BrowserAgentOp, { op: 'pointer' }>): Promise<unknown> {
    const frame = this.frameFor(tab, op.frame)
    const button: MouseButton = op.button ?? 'left'
    const modifiers = modifierBits(op.modifiers)
    const mask = { left: 1, right: 2, middle: 4 }[button]
    const mouse = (type: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}): Promise<unknown> =>
      this.deps.send(tab, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, modifiers, ...extra })
    const at = await this.spotOf(tab, frame, op)
    switch (op.action) {
      case 'move':
        await mouse('mouseMoved', at)
        break
      case 'down':
        await mouse('mouseMoved', at)
        await mouse('mousePressed', at, { button, buttons: mask, clickCount: 1 })
        break
      case 'up':
        await mouse('mouseReleased', at, { button, buttons: 0, clickCount: 1 })
        await this.deps.settle(tab)
        break
      case 'wheel':
        await mouse('mouseMoved', at)
        await mouse('mouseWheel', at, { deltaX: op.deltaX ?? 0, deltaY: op.deltaY ?? 0 })
        await sleep(120)
        break
      case 'click': {
        await mouse('mouseMoved', at)
        for (let count = 1; count <= Math.max(1, op.clickCount ?? 1); count++) {
          await mouse('mousePressed', at, { button, buttons: mask, clickCount: count })
          await mouse('mouseReleased', at, { button, buttons: 0, clickCount: count })
        }
        await this.deps.settle(tab)
        break
      }
      case 'drag': {
        if (!op.to) throw new Error('A drag needs somewhere to end: to: a target or x/y.')
        const end = await this.spotOf(tab, frame, op.to)
        const state = await this.deps.attach(tab)
        // HTML5 drag and drop would start an OS drag a script cannot finish; with interception on,
        // Chromium hands the drag's data over and the drop is dispatched through the protocol.
        state.drag = null
        const intercept = await this.deps.send(tab, 'Input.setInterceptDrags', { enabled: true }).then(() => true, () => false)
        try {
          await mouse('mouseMoved', at)
          await mouse('mousePressed', at, { button, buttons: mask, clickCount: 1 })
          const steps = Math.max(1, op.steps ?? 12)
          for (let step = 1; step <= steps; step++) {
            const point = { x: at.x + ((end.x - at.x) * step) / steps, y: at.y + ((end.y - at.y) * step) / steps }
            await mouse('mouseMoved', point, { button, buttons: mask })
            await sleep(16)
          }
          if (state.drag) {
            for (const type of ['dragEnter', 'dragOver', 'drop']) {
              await this.deps.send(tab, 'Input.dispatchDragEvent', { type, x: end.x, y: end.y, data: state.drag, modifiers })
            }
          }
          await mouse('mouseReleased', end, { button, buttons: 0, clickCount: 1 })
        } finally {
          if (intercept) await this.deps.send(tab, 'Input.setInterceptDrags', { enabled: false }).catch(() => null)
        }
        await this.deps.settle(tab)
        return { from: at, to: end, html5: Boolean(state.drag) }
      }
    }
    return at
  }

  /** Files into a file input, or into the chooser that clicking the target opens. */
  async upload(tab: TabHandle, frame: WebFrameMain | null, target: string, files: string[]): Promise<unknown> {
    const missing = files.filter((file) => !existsSync(file))
    if (missing.length) throw new Error(`There is no file at ${missing.join(', ')}.`)
    const state = await this.deps.attach(tab)
    if (!frame) {
      await this.deps.evaluate(tab, '0', true)
      const found = await this.deps.send(tab, 'Runtime.evaluate', { expression: `__rocket.element(${JSON.stringify(target)})`, contextId: state.world, returnByValue: false }) as
        { result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string }; text?: string } }
      if (found.exceptionDetails) throw new Error((found.exceptionDetails.exception?.description ?? found.exceptionDetails.text ?? 'Not found').replace(/^Error: /, '').split('\n')[0])
      const objectId = found.result?.objectId
      const isInput = objectId && (await this.deps.send(tab, 'Runtime.callFunctionOn', {
        objectId, returnByValue: true, functionDeclaration: 'function () { return this instanceof HTMLInputElement && this.type === "file" }'
      }) as { result: { value: boolean } }).result.value
      if (objectId && isInput) {
        await this.deps.send(tab, 'DOM.setFileInputFiles', { files, objectId })
        return { files, via: 'input' }
      }
    }
    state.chooser = null
    await this.deps.send(tab, 'Page.setInterceptFileChooserDialog', { enabled: true })
    try {
      await this.deps.click(tab, target, frame)
      for (const deadline = Date.now() + 5_000; state.chooser === null && Date.now() < deadline;) await sleep(50)
      if (state.chooser === null) throw new Error(`Clicking ${target} did not open a file chooser. Point at the file input itself (input[type=file]) or the button that opens it.`)
      await this.deps.send(tab, 'DOM.setFileInputFiles', { files, backendNodeId: state.chooser })
      return { files, via: 'chooser' }
    } finally {
      await this.deps.send(tab, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => null)
    }
  }

}
