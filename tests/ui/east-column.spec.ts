import { test, expect, section, openAddMenu, addPaneBeside } from './app'

test('east chat column beside the side panel', async ({ rocket }) => {
  const { page } = rocket

  await test.step('add a pane in the east column', async () => {
    await (await section(page, 'Browser')).click()
    await addPaneBeside(page, 0)
    await (await openAddMenu(page, 0)).getByRole('menuitem', { name: 'Add a chat right of browser' }).click()
    await expect(page.locator('.chat-east')).toBeVisible()
    await expect(page.locator('.chat-east [data-pane-index="2"]')).toBeVisible()
    await expect(page.locator('.chat-main [data-pane-index="0"]')).toBeVisible()
    await expect(page.locator('.chat-main [data-pane-index="1"]')).toBeVisible()
  })

  await test.step('move a main pane east and back', async () => {
    await (await openAddMenu(page, 1)).getByRole('menuitem', { name: 'Move this chat right of browser' }).click()
    await expect(page.locator('.chat-east [data-pane-index="1"]')).toBeVisible()
    await (await openAddMenu(page, 1)).getByRole('menuitem', { name: 'Move this chat to the main column' }).click()
    await expect(page.locator('.chat-main [data-pane-index="1"]')).toBeVisible()
  })

  await test.step('closing the side panel balances the two chat columns', async () => {
    await (await openAddMenu(page, 1)).getByRole('menuitem', { name: 'Move this chat right of browser' }).click()
    await expect(page.locator('.chat-main [data-pane-index="0"]')).toBeVisible()
    await expect(page.locator('.chat-east [data-pane-index="1"]')).toBeVisible()
    // Pane 2 stayed in the east column from the first step; card widths balance only when each column holds one pane.
    await page.locator('.chat-east [data-pane-index="2"]').getByRole('button', { name: /^Close tab:/ }).click()
    await expect(page.locator('.chat-east [data-pane-index="2"]')).toHaveCount(0)

    const eastDivider = page.getByRole('separator', { name: 'Resize browser and east panes' })
    const dividerBox = await eastDivider.boundingBox()
    expect(dividerBox).not.toBeNull()
    await eastDivider.dispatchEvent('pointerdown', { pointerId: 1, button: 0, clientX: dividerBox!.x + dividerBox!.width / 2, clientY: dividerBox!.y + 100 })
    await eastDivider.dispatchEvent('pointermove', { pointerId: 1, clientX: dividerBox!.x + 120, clientY: dividerBox!.y + 100 })
    await eastDivider.dispatchEvent('pointerup', { pointerId: 1, clientX: dividerBox!.x + 120, clientY: dividerBox!.y + 100 })

    await (await section(page, 'Browser')).click()
    await expect(page.locator('.browser')).toBeHidden()

    const mainBox = await page.locator('.chat-main').boundingBox()
    const eastBox = await page.locator('.chat-east').boundingBox()
    expect(mainBox).not.toBeNull()
    expect(eastBox).not.toBeNull()
    expect(Math.abs(mainBox!.width - eastBox!.width)).toBeLessThan(4)
  })

  await rocket.capture('east-column')
})
