import { test, expect } from './app'

// A reply's links get a tick only on pages the turn opened; unopened citations stay unmarked.
// The search in the turn is a query, so it is never a source.
test('opened citations in a reply get a source mark; unopened ones do not', async ({ rocket }) => {
  const { page } = rocket
  await page.locator('.composer-folder').click()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('UI check: cite')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const reply = page.locator('.turn .prose').last()
  await expect(reply).toContainText('not verified')
  const opened = reply.locator('a', { hasText: 'the auth docs' }).locator('.source-mark')
  await expect(opened).toHaveClass(/is-opened/)
  await expect(opened).toHaveAttribute('title', 'Opened this turn')
  await expect(reply.locator('a', { hasText: 'a blog post' }).locator('.source-mark')).toHaveCount(0)
  await expect(reply.locator('.source-mark')).toHaveCount(1)
  await rocket.capture('source-marks')
})
