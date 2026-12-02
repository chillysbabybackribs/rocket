import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, section } from './app'

test('verification retains the same tab and user-established session across continuation and restart', async ({ rocket }) => {
  rocket.allowConsoleError(/Failed to load resource: the server responded with a status of 403/)
  const op = async (operation: Record<string, unknown>) => {
    const channel = JSON.parse(await readFile(join(rocket.profile, 'control-channel.json'), 'utf8'))
    const response = await fetch(`http://127.0.0.1:${channel.port}/control/${channel.secret}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'browser.op', params: { op: { chat: null, ...operation } } })
    })
    const body = await response.json()
    if (!body.ok) throw new Error(body.error)
    return body.result
  }
  await (await section(rocket.page, 'Browser')).click()
  const tabs = await op({ op: 'tabs' })
  const tab = tabs.find((entry: { active: boolean }) => entry.active).id
  const read = (url: string | null = null) => op({ op: 'read', tab, url, focus: 'text', selector: null, max: null })
  const blocked = await read(rocket.origin + '/verification')
  expect(blocked).toContain('BROWSER_VERIFICATION_REQUIRED')
  expect(blocked).toContain(`read tab ${tab} without a URL`)
  const browser = await rocket.surface('browser')
  await expect(browser.getByRole('button', { name: 'Complete verification' })).toBeVisible()
  const documentStart = await browser.evaluate(() => performance.timeOrigin)
  expect(await read()).toContain('BROWSER_VERIFICATION_REQUIRED')
  expect(await browser.evaluate(() => performance.timeOrigin)).toBe(documentStart)
  await rocket.capture('verification-waiting')
  // The user's input, outside the agent channel, completes the local fixture.
  await browser.getByRole('button', { name: 'Complete verification' }).click()
  await expect(browser.getByRole('heading', { name: 'Account ready' })).toBeVisible()
  const verifiedDocument = await browser.evaluate(() => performance.timeOrigin)
  expect(await read()).toContain('Your verified session is still here.')
  expect(await browser.evaluate(() => performance.timeOrigin)).toBe(verifiedDocument)
  expect((await op({ op: 'tabs' })).map((entry: { id: string }) => entry.id)).toEqual(tabs.map((entry: { id: string }) => entry.id))
  await rocket.capture('verification-resumed')
  await rocket.restart()
  await expect((await rocket.surface('browser')).getByRole('heading', { name: 'Account ready' })).toBeVisible()
  expect(await read()).toContain('Your verified session is still here.')
})
