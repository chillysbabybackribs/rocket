import { overlay, test, expect, section } from './app'

// There is no system title bar or usage tab. The window bar across the top, above every column,
// always ends with the window controls; while the side panel is closed its places switch waits
// beside them, and while it is open the switch leads the panel's own tab line. The bar and the empty tab strip are native drag regions. Usage is a
// status line centered in the window's bottom margin, a bar per provider and no numbers, and a
// provider's card opens upward from it in a native surface that may lie over the browser.
test('the window bar ends with the controls, the places switch beside them while the panel is closed; usage is the bottom line', async ({ rocket }) => {
  const { page } = rocket
  const line = page.getByRole('group', { name: 'Subscription usage', exact: true })
  const controls = page.getByRole('group', { name: 'Window controls' })
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!

  await test.step('No penguin or usage tab; the bar spans the window above the chat and ends with the controls', async () => {
    await expect(page.locator('.notch, .titlebar, .titlebar-linux, .traffic, .window-band')).toHaveCount(0)
    await expect(page.getByAltText('Linux')).toHaveCount(0)
    const [bar, chat, places] = await Promise.all(['.window-bar', '.chat', '.window-bar .place-switch'].map(box))
    expect(bar.y).toBe(0)
    expect(bar.height).toBe(44)
    expect(chat.y).toBeCloseTo(bar.y + bar.height, 0)
    await expect(controls).toHaveCount(1)
    const keys = (await controls.boundingBox())!
    expect(keys.y).toBeGreaterThanOrEqual(bar.y)
    expect(keys.y + keys.height).toBeLessThanOrEqual(bar.y + bar.height)
    expect(Math.abs(keys.x + keys.width - (chat.x + chat.width))).toBeLessThan(2)
    // Closed, the places switch stands just before the controls, inside the bar.
    expect(places.x + places.width).toBeLessThan(keys.x)
    expect(keys.x - (places.x + places.width)).toBeLessThan(40)
    expect(places.y).toBeGreaterThanOrEqual(bar.y)
    expect(places.y + places.height).toBeLessThanOrEqual(bar.y + bar.height)
    for (const name of ['Minimize window', 'Zoom window', 'Close window']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
    }
  })

  await test.step('Docked, the places lead the panel’s tab line after a hairline, and the controls stay at the bar’s right end', async () => {
    await (await section(page, 'Browser')).click()
    await expect(page.getByRole('region', { name: 'Browser', exact: true })).toBeVisible()
    await expect(controls).toHaveCount(1)
    await expect(page.locator('.side-strip .window-controls')).toHaveCount(0)
    await expect(page.locator('.window-bar .place-switch')).toHaveCount(0)
    const [bar, side, places, divider, tabs, label] = await Promise.all(['.window-bar', '.side', '.side-strip .place-switch', '.side-strip .place-divider', '.btabs-list', '.btab.is-active .btab-title'].map(box))
    const keys = (await controls.boundingBox())!
    expect(keys.y + keys.height).toBeLessThanOrEqual(bar.y + bar.height)
    expect(Math.abs(keys.x + keys.width - (side.x + side.width))).toBeLessThan(2)
    // The switch leads the strip, level with the tabs' labels, and a hairline parts it from the tabs.
    expect(places.x - side.x).toBeGreaterThan(0)
    expect(places.x - side.x).toBeLessThan(14)
    expect(Math.abs(places.y + places.height / 2 - (label.y + label.height / 2))).toBeLessThan(4)
    expect(divider.x).toBeGreaterThan(places.x + places.width)
    expect(tabs.x).toBeGreaterThanOrEqual(divider.x + divider.width)
    await expect(page.locator('.side-strip .place-key')).toHaveCount(3)
    await expect(page.locator('.side-strip .place-key.is-on')).toHaveAttribute('data-section', 'browser')
    expect(side.y).toBeCloseTo(bar.y + bar.height, 0)
    await rocket.capture('titlebar-docked')
  })

  await test.step('The bar and the empty tab strip are native drag regions; controls, places, tabs and buttons are not', async () => {
    // Moving the window is the window manager's or compositor's job (on Wayland an app cannot place
    // its own window), so what can be checked here is which parts of the header hand the drag over.
    const region = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))
    expect(await region('.window-bar')).toBe('drag')
    expect(await region('.place-switch')).toBe('no-drag')
    expect(await region('.window-bar .window-controls')).toBe('no-drag')
    expect(await region('.side-strip')).toBe('drag')
    expect(await region('.btabs')).toBe('drag')
    expect(await region('.browser-address-cluster')).toBe('no-drag')
    expect(await region('.btab')).toBe('no-drag')
    expect(await region('.btab-new')).toBe('no-drag')
    // The tabs have the strip's whole width.
    const strip = (await page.locator('.side-strip-slot').boundingBox())!
    expect((await page.locator('.btabs').boundingBox())!.width).toBeCloseTo(strip.width, 0)
    expect((await page.locator('.btab').first().boundingBox())!.width).toBeGreaterThan(100)
  })

  await test.step('Usage is a line centered in the bottom margin under the cards: a bar per provider, no numbers, nothing in the bar', async () => {
    await expect(page.locator('.window-bar .usage-line, .window-bar .usage-item')).toHaveCount(0)
    await expect(line.getByRole('button', { name: /usage:/ })).toHaveCount(4)
    await expect(line.locator('.usage-bar')).toHaveCount(4)
    await expect(line).not.toContainText('%')
    const box = (await line.boundingBox())!
    const chat = (await page.locator('.chat').first().boundingBox())!
    const { innerWidth, innerHeight } = await page.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
    expect(box.y).toBeGreaterThanOrEqual(chat.y + chat.height - 1)
    expect(box.y + box.height).toBeLessThanOrEqual(innerHeight)
    expect(box.x + box.width / 2).toBeCloseTo(innerWidth / 2, 0)
    await rocket.capture('titlebar-usage')
  })

  await test.step('A 12-hour clock without AM or PM sits centered in the top window bar', async () => {
    const clock = page.locator('.clock')
    await expect(clock).toHaveText(/^(1[0-2]|[1-9]):[0-5]\d$/)
    const box = (await clock.boundingBox())!
    const bar = (await page.locator('.window-bar').boundingBox())!
    const { innerWidth } = await page.evaluate(() => ({ innerWidth: window.innerWidth }))
    expect(box.y).toBeGreaterThanOrEqual(bar.y)
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y + bar.height)
    expect(box.x + box.width / 2).toBeCloseTo(innerWidth / 2, 0)
  })

  await test.step('With the browser open, a provider\'s native card opens upward from the line and stays in the window', async () => {
    await page.getByRole('button', { name: /^Antigravity usage/ }).hover()
    const flyout = (await overlay(page, 'flyout')).getByRole('group', { name: 'Antigravity usage', exact: true })
    await expect(flyout).toBeVisible()
    const native = await rocket.app.evaluate(({ BrowserWindow, WebContentsView }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v instanceof WebContentsView && (v as InstanceType<typeof WebContentsView>).webContents.getTitle() === 'Rocket overlay: flyout').map(v => v.getBounds())[0])
    const item = (await page.getByRole('button', { name: /^Antigravity usage/ }).boundingBox())!
    expect(native.y + native.height).toBeLessThanOrEqual(item.y + 1)
    const surface = await overlay(page, 'flyout')
    for (const provider of ['Claude', 'Codex', 'Cursor', 'Antigravity']) {
      await page.getByRole('button', { name: new RegExp(`^${provider} usage`) }).hover()
      const group = surface.getByRole('group', { name: `${provider} usage`, exact: true })
      await expect(group).toBeVisible()
      // Visibility alone permits clipping by the native viewport. Check the full panel
      // and every text/control rectangle after its entrance animation settles.
      await expect.poll(() => group.evaluate(element => {
        const viewport = { width: innerWidth, height: innerHeight }
        const nodes = [element, ...element.querySelectorAll('*')]
        return nodes.every(node => {
          const r = node.getBoundingClientRect()
          return r.left >= 0 && r.top >= 0 && r.right <= viewport.width && r.bottom <= viewport.height
        }) && document.body.getBoundingClientRect().x === 0 && getComputedStyle(document.body).padding === '0px'
      })).toBe(true)
    }
    await rocket.capture('titlebar-usage-flyout')
  })
})
