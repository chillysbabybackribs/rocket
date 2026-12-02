import { overlay, test, expect, section, openHistory } from './app'

// Tools, Library (shown as Files) and Browser are the places switch: on the panel tab line while
// the panel is open, beside the window controls while it is closed. Chat history is in the
// composer's + menu. Menus use native surfaces above both chat and browser.
test('side panels and chat history open from the places switch and composer', async ({ rocket }) => {
  const { page } = rocket
  const library = await section(page, 'Library')
  const browser = await section(page, 'Browser')

  await test.step('Library and Browser are always visible on the places switch', async () => {
    await expect(library).toBeVisible()
    await expect(browser).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sections', exact: true })).toHaveCount(0)
    await browser.click()
    await expect(page.getByRole('region', { name: 'Browser', exact: true })).toBeVisible()
    await expect(browser).toHaveAttribute('aria-pressed', 'true')
    await library.click()
    await expect(page.getByRole('complementary', { name: 'Files', exact: true })).toBeVisible()
    await rocket.capture('notch-sections')
  })

  await test.step('Chat history opens as a palette over the whole window', async () => {
    const palette = await openHistory(page)
    const box = (await palette.boundingBox())!
    expect(box.width).toBeGreaterThan(300)
    expect(box.width).toBeLessThan(await page.evaluate(() => innerWidth))
    await expect(palette).toBeVisible()
    await (await overlay(page, 'modal')).keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
  })
})
