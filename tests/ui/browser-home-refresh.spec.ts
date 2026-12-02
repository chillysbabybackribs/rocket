import { test, expect, section } from './app'

test('Home disables reload and retains its document through refresh commands', async ({ rocket }) => {
  await (await section(rocket.page, 'Browser')).click()
  const page = await rocket.surface('browser')
  await expect(rocket.page.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled()
  await rocket.page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.locator('.home-clock')).toBeVisible()
  await expect(rocket.page.getByRole('button', { name: 'Reload unavailable on Home', exact: true })).toBeDisabled()
  const documentStart = await page.evaluate(() => performance.timeOrigin)
  let navigations = 0
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++ })
  await rocket.page.getByRole('button', { name: 'Home', exact: true }).click()
  await rocket.page.evaluate(() => (window as any).rocket.browser.send({ type: 'reload' }))
  await page.locator('.home-clock').click()
  for (const key of ['Control+r', 'Control+Shift+r', 'F5', 'Shift+F5']) await page.keyboard.press(key)
  // Allow a mistakenly dispatched reload to reach navigation before checking persistence.
  await page.waitForTimeout(300)
  expect(navigations).toBe(0)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart)
  await rocket.capture('home-reload-disabled')
  await rocket.page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(rocket.page.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled()
})
