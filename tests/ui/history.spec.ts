import { join } from 'node:path'
import { test, expect, openHistory, openAddMenu, overlay, addPaneBeside } from './app'
import { seedLongChat } from '../fixtures/long-chat'

// The chat history palette (src/renderer/src/components/History.tsx): one dialog over the whole
// window, whichever pane opened it. It searches, previews the highlighted chat, renames, deletes
// with Undo, and opens a pick in the pane it came from, or goes to the pane already showing it.

test('the chat history finds, previews, renames, deletes and restores chats, and opens them where asked', async ({ rocket }) => {
  const db = join(rocket.profile, 'rocket.db')
  seedLongChat(db, { turns: 3, cwd: rocket.workspace, title: 'Release checklist', seed: 1 })
  seedLongChat(db, { turns: 2, cwd: rocket.workspace, title: 'Billing export', seed: 2 })
  seedLongChat(db, { turns: 1, cwd: rocket.workspace, title: 'Onboarding copy', seed: 3 })
  await rocket.restart()
  const { page, app } = rocket
  const panes = page.locator('.pane')

  await test.step('Search narrows the list and the preview reads the highlighted chat', async () => {
    const history = await openHistory(page)
    await expect(history.getByRole('option')).toHaveCount(4)
    // Centred in the window, and as large as it allows up to 1240 by 820.
    const box = (await history.boundingBox())!
    const window = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    expect(Math.abs(box.x + box.width / 2 - window.width / 2)).toBeLessThan(2)
    expect(Math.abs(box.y + box.height / 2 - window.height / 2)).toBeLessThan(2)
    expect(box.width).toBeCloseTo(Math.min(1240, window.width - 96), 0)
    expect(box.height).toBeCloseTo(Math.min(820, window.height - 96), 0)
    await history.getByRole('textbox', { name: 'Search chats' }).fill('billing')
    await expect(history.getByRole('option')).toHaveCount(1)
    const preview = history.locator('.history-preview')
    await expect(preview.locator('.history-title')).toHaveText('Billing export')
    await expect(preview.locator('.history-meta dd').nth(2)).toHaveText('2')
    await expect(preview.locator('.history-reply p')).not.toHaveText(/^(…|No reply yet\.)$/)
    await history.getByRole('textbox', { name: 'Search chats' }).fill('Turn 3:')
    await expect(history.getByRole('option')).toHaveCount(1)
    await expect(history.getByRole('option').first()).toContainText('Release checklist')
    await expect(preview.locator('.history-reply h4')).toHaveText('Matching passage · user')
    await expect(preview.locator('.history-reply p')).toContainText('Turn 3:')
    await rocket.capture('history-transcript-search')
    await history.getByRole('textbox', { name: 'Search chats' }).fill('billing')
    await expect(history.getByRole('option')).toHaveCount(1)
    await expect(preview.locator('.history-title')).toHaveText('Billing export')
    await rocket.capture('history-preview')
  })

  await test.step('F2 renames in place, and Escape clears the search before it closes', async () => {
    const modal = await overlay(page, 'modal')
    const history = modal.getByRole('dialog', { name: 'Chat history' })
    await modal.keyboard.press('F2')
    const field = history.getByRole('textbox', { name: 'Chat title' })
    await field.fill('Billing export v2')
    await field.press('Enter')
    await expect(history.locator('.history-title')).toHaveText('Billing export v2')
    await modal.keyboard.press('Escape')
    await expect(history.getByRole('option')).toHaveCount(4)
    await modal.keyboard.press('Escape')
    await expect(history).toHaveCount(0)
  })

  await test.step('Delete takes a chat away at once, and Undo or Ctrl+Z brings it back', async () => {
    const history = await openHistory(page)
    const onboarding = history.getByRole('option').filter({ hasText: 'Onboarding copy' })
    await onboarding.hover()
    await history.getByRole('button', { name: 'Delete chat: Onboarding copy' }).click()
    await expect(onboarding).toHaveCount(0)
    await history.getByRole('button', { name: 'Undo' }).click()
    await expect(onboarding).toHaveCount(1)
    await onboarding.hover()
    const modal = await overlay(page, 'modal')
    await modal.keyboard.press('Delete')
    await expect(onboarding).toHaveCount(0)
    await modal.keyboard.press('Control+z')
    await expect(onboarding).toHaveCount(1)
    await modal.keyboard.press('Escape')
    await expect(history).toHaveCount(0)
  })

  await test.step('With two panes, a pick opens in the pane the history came from', async () => {
    await addPaneBeside(page)
    await expect(panes).toHaveCount(2)
    await (await openAddMenu(page, 1)).getByRole('menuitem', { name: 'Chat history' }).click()
    const history = (await overlay(page, 'modal')).getByRole('dialog', { name: 'Chat history' })
    await expect(history.getByRole('button', { name: 'Opens in pane 2' })).toBeVisible()
    await expect(panes.nth(1)).toHaveClass(/is-history-target/)
    await rocket.capture('history-two-panes')
    await history.getByRole('option').filter({ hasText: 'Release checklist' }).click()
    await expect(panes.nth(1)).toHaveAttribute('aria-label', 'Release checklist')
    await expect(panes.nth(0)).not.toHaveAttribute('aria-label', 'Release checklist')
  })

  await test.step('A chat already on screen is gone to, not opened twice', async () => {
    await (await openAddMenu(page, 0)).getByRole('menuitem', { name: 'Chat history' }).click()
    const history = (await overlay(page, 'modal')).getByRole('dialog', { name: 'Chat history' })
    await history.getByRole('option').filter({ hasText: 'Release checklist' }).click()
    await expect(panes.nth(1)).toHaveClass(/is-focused/)
    await expect(panes.nth(0)).not.toHaveAttribute('aria-label', 'Release checklist')
  })

  await test.step('At the smallest window the palette still has room for the list and the preview', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 560))
    const history = await openHistory(page)
    await expect(history.locator('.history-list')).toBeVisible()
    await expect(history.locator('.history-preview')).toBeVisible()
    const box = (await history.boundingBox())!
    expect(box.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
    await rocket.capture('history-minimum-size')
    await (await overlay(page, 'modal')).keyboard.press('Escape')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 860))
  })
})
