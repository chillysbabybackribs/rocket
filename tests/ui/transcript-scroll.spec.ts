import { test, expect } from './app'

test('Scroll to latest reaches the bottom of a tall fill turn', async ({ rocket }) => {
  const { page } = rocket
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(
    `${Array.from({ length: 70 }, (_, i) => `Paragraph ${i + 1}: a long message to scroll through.`).join('\n\n')}\n\nUI check: stream`
  )
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.locator('.prose').last()).toContainText('Streaming from')
  await rocket.release()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  const scroller = page.locator('.transcript')
  await expect(page.locator('.turn.is-fill')).toHaveCount(1)
  // Let the initial turn-positioning window finish before the reader scrolls.
  await page.waitForTimeout(2700)
  await scroller.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2 })
  await page.getByRole('button', { name: 'Scroll to latest', exact: true }).click()
  await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
  await rocket.capture('transcript-scroll-bottom')
})
