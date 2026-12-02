import { test, expect } from './app'

test('columns fit restored preferences and both dividers resize neighbors', async ({ rocket }) => {
  await rocket.page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('rocket.prefs') ?? '{}')
    prefs.panes = [
      { chatId: null, tabs: [], column: 'main' },
      { chatId: null, tabs: [], column: 'east' }
    ]
    prefs.browserOpen = true
    prefs.browserWidth = 2000
    prefs.eastWidth = 1600
    localStorage.setItem('rocket.prefs', JSON.stringify(prefs))
  })
  await rocket.restart()
  const page = rocket.page
  const widths = () => page.locator('.chat-main, .side, .chat-east').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().width))
  await expect(page.locator('.app-divider')).toHaveCount(2)
  await expect.poll(() => page.locator('.chat-east').evaluate(el => el.getBoundingClientRect().right <= innerWidth)).toBe(true)
  // Reset clears oversized preferences and leaves enough slack to exercise each divider.
  await page.locator('.app-divider').first().focus()
  await page.keyboard.press('Home')
  for (const index of [0, 1]) {
    const before = await widths()
    const divider = page.locator('.app-divider').nth(index)
    await divider.focus()
    await page.keyboard.press('ArrowLeft')
    const after = await widths()
    expect(after[index]).toBeLessThan(before[index]!)
    expect(after[index + 1]).toBeGreaterThan(before[index + 1]!)
    expect(after[index === 0 ? 2 : 0]).toBeCloseTo(before[index === 0 ? 2 : 0]!, 0)
  }
  const handle = await page.locator('.app-divider').last().boundingBox()
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + 100)
  await page.mouse.down()
  await page.mouse.move(handle!.x - 25, handle!.y + 100, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('body')).not.toHaveClass(/is-resizing/)
  const beforeRestart = await widths()
  await rocket.restart()
  const restored = await rocket.page.locator('.chat-main, .side, .chat-east').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().width))
  restored.forEach((value, i) => expect(value).toBeCloseTo(beforeRestart[i]!, 0))
  await rocket.capture('columns-restored')
})
