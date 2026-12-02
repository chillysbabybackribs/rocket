import { test, expect } from './app'

// A model's todo list is not shown: the user does not want a planning UI. The fixture turn sends
// plan items as Claude Code's TodoWrite would; neither a drawer, a head-line count nor a tool row appears.
test('a model plan shows nowhere in the chat', async ({ rocket }) => {
  const { page } = rocket
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.locator('.composer-folder').click()
  await message.fill('UI check: plan')
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const noPlan = async (): Promise<void> => {
    await expect(page.getByRole('complementary', { name: 'Plan' })).toHaveCount(0)
    await expect(page.locator('.plan-toggle, .plan-row, .plan-steps')).toHaveCount(0)
    await expect(page.locator('.turn .tool-label', { hasText: /plan|todo/i })).toHaveCount(0)
  }
  // Mid-turn, after two plan updates.
  await expect(page.locator('.turn').getByText('Plain Node with no dependencies', { exact: false })).toBeVisible()
  await noPlan()

  await rocket.release()
  await expect(page.locator('.turn').getByText('each user sees only their own notes', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await noPlan()
  await rocket.capture('plan-hidden')
})
