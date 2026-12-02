import { test, expect, section } from './app'

// The side panel docks like a Chrome window (docs/mockups/browser-shell-clone.html): under the
// window bar, the tab strip on top, the toolbar row under it and the page flush beneath. There is
// no rail. Browser, Files and Tools are a switch of icons (docs/mockups/places-strip) that leads
// the panel's tab line, in the same spot for every place, and waits beside the window controls
// while the panel is closed; the window controls always end the bar.
test('the panel docks under the window bar and its places switch leads its tab line', async ({ rocket }) => {
  const { page } = rocket
  const places = page.locator('.place-switch')
  type Box = { left: number; right: number; top: number; bottom: number }
  const box = async (selector: string): Promise<Box> => page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  })

  const shown = async (name: 'Browser' | 'Library' | 'Tools' | null): Promise<void> => {
    for (const each of ['Browser', 'Library', 'Tools'] as const) {
      await expect(await section(page, each)).toHaveAttribute('aria-pressed', String(each === name))
    }
    // One switch at a time: in the tab line while the panel is open, in the window bar while closed.
    await expect(places).toHaveCount(1)
    await expect(places).toBeVisible()
    await expect(page.locator(name ? '.side-strip .place-switch' : '.window-bar .place-switch')).toHaveCount(1)
  }

  await test.step('closed to begin with: no rail, the chat has the width, the bar ends with the controls', async () => {
    await shown(null)
    await expect(page.locator('.side-rail')).toHaveCount(0)
    expect(await page.locator('.browser, .library-panel, .tools-panel').count()).toBe(0)
    const width = await page.evaluate(() => innerWidth)
    const chat = await box('.chat')
    expect(chat.right).toBeGreaterThan(width - 20)
    const controls = await box('.window-bar .window-controls')
    expect(controls.right).toBeGreaterThan(chat.right - 12)
    expect(controls.bottom).toBeLessThanOrEqual(chat.top)
    expect((await box('.window-bar .place-switch')).right).toBeLessThan(controls.left)
    await rocket.capture('side-closed')
  })

  await test.step('Browser docks in an inset card level with the chat: strip, toolbar and page', async () => {
    await (await section(page, 'Browser')).click()
    await expect(page.getByRole('region', { name: 'Browser', exact: true })).toBeVisible()
    await shown('Browser')
    const width = await page.evaluate(() => innerWidth)
    const [side, strip, bar, stage, chat, places] = await Promise.all(['.side', '.side-strip', '.side-address', '.browser-stage', '.chat', '.place-switch'].map(box))
    expect(side.top).toBeCloseTo(chat.top, 0)
    expect(side.bottom).toBeCloseTo(chat.bottom, 0)
    expect(side.right).toBeLessThan(width)
    expect(side.right).toBeGreaterThan(width - 20)
    expect(strip.top).toBeCloseTo(side.top + 1, 0)
    expect(bar.top).toBeCloseTo(strip.bottom, 0)
    expect(stage.top).toBeCloseTo(bar.bottom, 0)
    expect(stage.right).toBeCloseTo(side.right - 1, 0)
    expect(stage.bottom).toBeCloseTo(side.bottom - 1, 0)
    // The places lead the tab strip; the window controls end the bar, not the tab strip.
    expect(places.top).toBeGreaterThanOrEqual(strip.top)
    expect(places.bottom).toBeLessThanOrEqual(strip.bottom)
    expect(places.left - side.left).toBeLessThan(14)
    const controls = await box('.window-bar .window-controls')
    expect(controls.right).toBeGreaterThan(side.right - 12)
    expect(controls.bottom).toBeLessThanOrEqual(side.top)
    await expect(page.locator('.side-strip .window-controls')).toHaveCount(0)
    // The chat side's material, in the composer's two tones (docs/mockups/browser-light, A): the
    // selected tab and the toolbar row lit like the composer's box, the tab strip recessed like its
    // toolbar, the tab outlined in the composer's lit edge; the stage frame in the composer's fill.
    const look = await page.evaluate(() => ({
      theme: (document.querySelector('.side') as HTMLElement).dataset.browserTheme,
      frame: getComputedStyle(document.querySelector('.side-frame')!).backgroundColor,
      tab: getComputedStyle(document.querySelector('.btab.is-active')!).backgroundImage,
      strip: getComputedStyle(document.querySelector('.side-strip')!).backgroundImage,
      row: getComputedStyle(document.querySelector('.side-address')!).backgroundImage,
      edge: getComputedStyle(document.querySelector('.side')!).getPropertyValue('--edge').trim()
    }))
    expect(look.theme).not.toBe('light')
    expect(look.frame).toBe('rgb(21, 22, 23)')
    expect(look.tab).toContain('rgb(39, 40, 42)')
    expect(look.strip).toContain('rgba(0, 0, 0, 0.2)')
    expect(look.row).toContain('url(')
    expect(look.row).toContain('rgb(39, 40, 42)')
    expect(look.edge).toBe('rgb(80, 81, 85)')
    await rocket.capture('side-browser')
  })

  const docked: Box[] = []
  await test.step('Library, then Tools: the same frame, the places switch in the same spot', async () => {
    docked.push(await box('.place-switch'))
    await (await section(page, 'Library')).click()
    await expect(page.getByRole('complementary', { name: 'Files', exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Browser', exact: true })).toHaveCount(0)
    await shown('Library')
    docked.push(await box('.place-switch'))
    await expect(page.locator('.window-bar .window-controls')).toBeVisible()
    await rocket.capture('side-library')
    await (await section(page, 'Tools')).click()
    await expect(page.getByRole('complementary', { name: 'Tool usage', exact: true })).toBeVisible()
    await shown('Tools')
    docked.push(await box('.place-switch'))
    await rocket.capture('side-tools')
    // Browser's card has a top border the full-height places do not, so allow that pixel.
    for (const each of docked) {
      expect(each.left).toBeCloseTo(docked[0].left, 0)
      expect(Math.abs(each.top - docked[0].top)).toBeLessThanOrEqual(1)
    }
  })

  await test.step('clicking the shown place closes the panel; the controls stay in the bar', async () => {
    await (await section(page, 'Tools')).click()
    await expect(page.getByRole('complementary', { name: 'Tool usage', exact: true })).toHaveCount(0)
    await shown(null)
    await expect(page.locator('.window-bar .window-controls')).toBeVisible()
  })
})
