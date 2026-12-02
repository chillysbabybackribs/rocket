import { test, expect, section } from './app'

test('restored tabs load without selection and switching reuses their document', async ({ rocket }) => {
  await (await section(rocket.page, 'Browser')).click()
  await rocket.surface('browser')
  for (const path of ['/two', '/long']) {
    await rocket.page.evaluate(url => (window as any).rocket.browser.send({ type: 'newTab', url }), rocket.origin + path)
    await expect.poll(() => rocket.app.context().pages().some(page => page.url() === rocket.origin + path)).toBe(true)
  }
  await rocket.page.locator('.btab').first().click()
  await rocket.restart()
  if (!await rocket.page.locator('.btab').first().isVisible()) await (await section(rocket.page, 'Browser')).click()
  await expect.poll(async () => {
    const pages = rocket.app.context().pages()
    return Promise.all(['/two', '/long'].map(async path => {
      const page = pages.find(page => page.url() === rocket.origin + path)
      return page ? page.evaluate(() => document.readyState === 'complete') : false
    }))
  }, { timeout: 20_000 }).toEqual([true, true])
  const page = rocket.app.context().pages().find(page => page.url() === rocket.origin + '/long')!
  const before = await page.evaluate(() => ({ start: performance.timeOrigin, width: innerWidth, height: innerHeight }))
  await rocket.page.locator('.btab').nth(2).click()
  expect(await page.evaluate(() => ({ start: performance.timeOrigin, width: innerWidth, height: innerHeight }))).toEqual(before)
})
