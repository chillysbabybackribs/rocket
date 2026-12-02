import { test, expect, overlay } from './app'

// Effort rail beside the model picker (docs/mockups/effort-slider). The controlled default model
// reports low, high and max; Rocket's automatic effort uses max and the alternate reports none.
test('effort rail adjusts in the composer footer, shows a level tip, goes with the message, and hides for a model without levels', async ({ rocket }) => {
  const { page } = rocket
  const pane = page.locator('[data-pane-index="0"]')
  const message = pane.getByRole('textbox', { name: 'Message', exact: true })
  const effort = pane.locator('.composer-effort')
  await pane.locator('.composer-folder').click()

  // Nothing chosen: the hollow thumb sits on Rocket's strongest live level.
  await expect(effort).toBeVisible()
  await expect(effort).toHaveClass(/is-default/)
  await expect(effort).toHaveAttribute('aria-valuetext', 'Max (Rocket default)')
  await expect(effort).toHaveAttribute('aria-valuenow', '2')

  const flyout = await overlay(page, 'flyout')
  await effort.focus()
  await page.keyboard.press('Home')
  await expect(effort).toHaveAttribute('aria-valuetext', 'Low')
  await expect(effort).not.toHaveClass(/is-default/)
  await page.keyboard.press('End')
  await expect(effort).toHaveAttribute('aria-valuetext', 'Max')
  await expect(effort).toHaveAttribute('aria-valuenow', '2')
  await expect(effort).not.toHaveClass(/is-default/)
  const tip = flyout.getByRole('status', { name: 'UI default effort' })
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('Max')
  await expect(tip).toContainText('Deepest reasoning')
  await expect(tip).toContainText('Double-click for Rocket default · Max')
  await rocket.capture('effort-menu')
  expect(await page.evaluate(() => window.rocketMap.where().panes[0].effort)).toBe('max')

  await message.fill('UI check: stream')
  await pane.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(pane.locator('.prose').last()).toContainText('Streaming from claude.')
  const sent = await rocket.request() as Awaited<ReturnType<typeof rocket.request>> & { effort: string | null }
  expect(sent.effort).toBe('max')
  await rocket.capture('effort-chosen')
  await rocket.release()
  await expect.poll(() => page.evaluate(() => window.rocketMap.where().panes[0].running)).toBe(false)

  // A model with no levels has no effort control; going back finds the choice kept.
  const menuView = await overlay(page, 'menu')
  await pane.locator('.picker-trigger').click()
  await menuView.getByRole('tab', { name: 'Claude', exact: true }).click()
  await menuView.getByRole('group', { name: 'Claude models' }).getByRole('button', { name: /^UI alternate/ }).click()
  await expect(effort).toHaveCount(0)
  expect(await page.evaluate(() => window.rocketMap.where().panes[0].effort)).toBeNull()
  await pane.locator('.picker-trigger').click()
  await menuView.getByRole('tab', { name: 'Claude', exact: true }).click()
  await menuView.getByRole('group', { name: 'Claude models' }).getByRole('button', { name: /^UI default/ }).click()
  await expect(effort).toHaveAttribute('aria-valuetext', 'Max')

  // Double-click resets to default, and the app map sets or refuses levels the same way.
  await effort.dblclick()
  await expect(effort).toHaveClass(/is-default/)
  await expect(effort).toHaveAttribute('aria-valuetext', 'Max (Rocket default)')
  expect(await page.evaluate(() => window.rocketMap.where().panes[0].effort)).toBe('max')
  expect((await page.evaluate(() => window.rocketMap.act('composer.effort', { level: 'high' }))).ok).toBe(true)
  await expect(effort).toHaveAttribute('aria-valuetext', 'High')
  const refused = await page.evaluate(() => window.rocketMap.act('composer.effort', { level: 'ultra' }))
  expect(refused.ok).toBe(false)
  expect(refused.ok ? null : refused.error).toMatch(/UI default offers low, high, max or default, not "ultra"/)
  expect((await page.evaluate(() => window.rocketMap.act('composer.effort', { level: 'default' }))).ok).toBe(true)
  await expect(effort).toHaveAttribute('aria-valuetext', 'Max (Rocket default)')
  const before = sent.turnId
  await message.fill('UI check: stream')
  await pane.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(async () => (await rocket.request()).turnId).not.toBe(before)
  expect((await rocket.request() as typeof sent).effort).toBe('max')
})
