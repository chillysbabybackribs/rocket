import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { UiSnapshot } from '../../src/shared/types'
import { test, expect, section } from './app'
import { assertOverlay, nativeViews } from './safeguards'

test('main captures native views without changing the UI and falls back explicitly', async ({ rocket }, info) => {
  const { page, app, profile } = rocket
  const channel = JSON.parse(await readFile(join(profile, 'control-channel.json'), 'utf8'))
  const control = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    const response = await fetch(`http://127.0.0.1:${channel.port}/control/${channel.secret}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, params })
    })
    const body = await response.json()
    if (!body.ok) throw new Error(body.error)
    return body.result
  }
  await (await section(page, 'Browser')).click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('An unsent draft stays here')
  await message.focus()
  const browser = await rocket.surface('browser')
  await expect(browser.getByRole('heading', { name: 'Rocket browser check' })).toBeVisible()
  const before = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    return { bounds: window.getBounds(), focus: window.webContents.focusedFrame?.url }
  })
  const snapshot = async (): Promise<UiSnapshot> => control('ui.snapshot') as Promise<UiSnapshot>
  const composed = await snapshot()
  expect(composed.capture).toBe('window')
  expect(composed.images).toHaveLength(1)
  expect(composed.images[0]!.base64.length).toBeGreaterThan(100)
  expect(composed.shell.controls.some(control => control.name === 'Message')).toBe(true)
  expect(composed.shell.panels.some(panel => panel.name === 'New chat')).toBe(true)
  expect(composed.views.some(view => view.url.startsWith(rocket.origin))).toBe(true)
  expect(composed.instance.mainBundleSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.parse(await readFile(join(composed.directory, 'snapshot.json'), 'utf8')).capture).toBe(composed.capture)
  await info.attach('Snapshot: composed window', { path: composed.images[0]!.path, contentType: 'image/png' })
  const view = composed.views.find(entry => entry.url.startsWith(rocket.origin))!
  const pixel = await app.evaluate(({ nativeImage }, { path, bounds }) => {
    const image = nativeImage.createFromPath(path)
    const rgba = image.crop({ x: Math.round(bounds.x + 25), y: Math.round(bounds.y + bounds.height - 25), width: 1, height: 1 }).toBitmap()
    return [...rgba]
  }, { path: composed.images[0]!.path, bounds: view.bounds })
  expect(pixel.slice(0, 3)).toEqual([255, 243, 238])
  const display = await app.evaluate(() => { const value = process.env.DISPLAY; delete process.env.DISPLAY; return value })
  try {
    const fallback = await snapshot()
    expect(fallback.capture).toBe('surfaces')
    expect(fallback.warnings.join(' ')).toContain('do not prove overlay stacking')
    expect(fallback.images.length).toBeGreaterThanOrEqual(2)
    expect(fallback.directory).not.toBe(composed.directory)
    for (const image of fallback.images) await info.attach(image.label, { path: image.path, contentType: 'image/png' })
  } finally {
    await app.evaluate((_electron, value) => { if (value === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = value }, display)
  }
  await expect(message).toHaveValue('An unsent draft stays here')
  await expect(message).toBeFocused()
  expect(await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    return { bounds: window.getBounds(), focus: window.webContents.focusedFrame?.url }
  })).toEqual(before)
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(new URL(rocket.origin).host)
  const suggestions = await rocket.surface('suggestions')
  await expect(suggestions.locator('body')).toContainText('UI page one')
  const nativeBrowser = (await nativeViews(app)).find(entry => entry.url.startsWith(rocket.origin))!
  await assertOverlay(app, nativeBrowser)
  const overlay = await snapshot()
  const dropdown = overlay.views.find(entry => entry.url.endsWith('/suggest.html'))!
  expect(dropdown).toBeDefined()
  expect(dropdown.z).toBeGreaterThan(overlay.views.find(entry => entry.url.startsWith(rocket.origin))!.z)
  expect(overlay.capture).toBe('window')
  await expect(page.getByRole('textbox', { name: 'Address', exact: true })).toBeFocused()
  await expect(suggestions.locator('body')).toContainText('UI page one')
  await info.attach('Snapshot: native dropdown overlay', { path: overlay.images[0]!.path, contentType: 'image/png' })
})
