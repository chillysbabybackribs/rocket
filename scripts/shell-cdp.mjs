// Talk to the live Rocket shell over Chromium CDP (DevToolsActivePort). Used by supervisors
// that used to go through rocket_ui / rocket_ui_run.
import { chromium } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function browserEndpoint(userDataPath) {
  const [portLine, pathLine] = (await readFile(join(userDataPath, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
  if (!/^\d+$/.test(portLine ?? '') || !pathLine?.startsWith('/devtools/browser/')) {
    throw new Error('Rocket’s debugging port is not ready. Restart Rocket and try again.')
  }
  try {
    const response = await fetch(`http://127.0.0.1:${portLine}/json/version`, { signal: AbortSignal.timeout(2_000) })
    if (response.ok) {
      const url = (await response.json()).webSocketDebuggerUrl
      if (typeof url === 'string' && url.startsWith('ws://127.0.0.1:')) return url
    }
  } catch { /* fall through to DevToolsActivePort path */ }
  return `ws://127.0.0.1:${portLine}${pathLine}`
}

async function shellPage(userDataPath) {
  const browser = await chromium.connectOverCDP(await browserEndpoint(userDataPath))
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (await page.evaluate(() => typeof window.rocketMap?.where === 'function').catch(() => false)) {
        return { browser, page }
      }
    }
  }
  await browser.close()
  throw new Error('Rocket’s shell page was not found over CDP.')
}

/** Current app-map where line, including pane chat ids and running state. */
export async function shellWhere(userDataPath) {
  const { browser, page } = await shellPage(userDataPath)
  try {
    return await page.evaluate(() => window.rocketMap.where())
  } finally {
    await browser.close()
  }
}

/** Fill the message box in a pane and send, if the lane still matches and the draft is empty. */
export async function shellSend(userDataPath, { pane, chatId, provider, text, cwdTitle }) {
  const { browser, page } = await shellPage(userDataPath)
  try {
    return await page.evaluate(async ({ pane, chatId, provider, text, cwdTitle }) => {
      const current = window.rocketMap.where()
      const lane = current.panes.find((entry) => entry.index === pane)
      if (!lane || lane.chatId !== chatId || lane.provider !== provider || lane.running) return 'changed'
      const root = document.querySelectorAll('.pane')[pane]
      if (!root) return 'changed'
      const folder = root.querySelector('.composer-folder')
      if (folder?.getAttribute('title') !== cwdTitle) return 'folder-changed'
      const input = root.querySelector('[role="textbox"][aria-label="Message"]')
      if (!(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement)) return 'changed'
      if (input.value.trim()) return 'draft'
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const send = [...root.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Send')
      if (!send) return 'changed'
      send.click()
      return 'sent'
    }, { pane, chatId, provider, text, cwdTitle })
  } finally {
    await browser.close()
  }
}

/** Stop the running turn in the pane that owns a chat. */
export async function shellStopChat(userDataPath, chatId) {
  const where = await shellWhere(userDataPath)
  const pane = where.panes.find((entry) => entry.chatId === chatId)
  if (!pane) return
  const { browser, page } = await shellPage(userDataPath)
  try {
    await page.evaluate((paneIndex) => {
      const root = document.querySelectorAll('.pane')[paneIndex]
      const stop = root && [...root.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Stop')
      stop?.click()
    }, pane.index)
  } finally {
    await browser.close()
  }
}
