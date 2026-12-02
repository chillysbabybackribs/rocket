import { test, expect, overlay } from './app'

test('click-only model menus stay stable and select independently on both sides of the browser', async ({ rocket }) => {
  const { page } = rocket
  await page.evaluate(() => window.rocketMap.act('pane.add', { column: 'east' }))
  await page.evaluate(() => window.rocketMap.go('browser'))
  await expect(await rocket.surface('browser')).toHaveURL(/\/one$/)
  await expect(page.locator('.pane')).toHaveCount(2)
  const menu = await overlay(page, 'menu')
  for (const index of [0, 1]) {
    const pane = page.locator('.pane').nth(index)
    const other = page.locator('.pane').nth(1 - index)
    await pane.locator('.picker-trigger').click()
    const providers = menu.getByRole('dialog', { name: 'Provider and model', exact: true })
    await expect(providers).toBeVisible()
    await menu.evaluate(() => {
      Object.assign(window, { pickerResizes: 0 })
      window.onresize = () => { (window as unknown as { pickerResizes: number }).pickerResizes++ }
    })
    for (const label of ['Codex', 'Claude', 'Cursor', 'Codex']) {
      const provider = providers.getByRole('tab', { name: label, exact: true })
      await provider.hover()
      await provider.click()
      const models = menu.getByRole('group', { name: `${label} models` })
      await expect(models).toBeVisible()
      const box = (await models.boundingBox())!
      const viewport = await menu.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
    }
    expect(await menu.evaluate(() => (window as unknown as { pickerResizes: number }).pickerResizes)).toBe(0)
    await rocket.capture(`model-picker-pane-${index}`)
    const otherLabel = await other.locator('.picker-trigger').textContent()
    await menu.getByRole('group', { name: 'Codex models' }).getByRole('button').last().click()
    await expect(providers).toHaveCount(0)
    await expect(pane.locator('.picker-trigger')).toHaveClass(/provider-codex/)
    await expect(other.locator('.picker-trigger')).toHaveText(otherLabel!)
    await pane.locator('.picker-trigger').click()
    await providers.getByRole('tab', { name: 'Codex', exact: true }).focus()
    await menu.keyboard.press('ArrowLeft')
    await expect(menu.getByRole('group', { name: 'Claude models' })).toBeVisible()
    await menu.keyboard.press('Escape')
    await expect(providers).toHaveCount(0)
    await pane.locator('.picker-trigger').click()
    await expect(providers).toBeVisible()
    await menu.mouse.click(10, 10)
    await expect(providers).toHaveCount(0)
  }
})
