import { test, expect, overlay } from './app'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('Codex billing switches between subscription and a saved API key without deleting the key', async ({ rocket }) => {
  const { page, profile } = rocket
  const modeFile = join(profile, 'provider-access.json')
  const openPicker = async () => {
    await page.locator('.picker-trigger').click()
    const menu = await overlay(page, 'menu')
    const dialog = menu.getByRole('dialog', { name: 'Provider and model' })
    await dialog.getByRole('tab', { name: 'Codex', exact: true }).click()
    return dialog
  }

  // Make Codex the chat's provider so the composer shows its billing chip.
  await openPicker()
  const menu = await overlay(page, 'menu')
  await menu.getByRole('dialog', { name: 'Provider and model' }).locator('.model-option').first().click()
  await expect(page.locator('.picker-trigger .access-chip')).toHaveText('Subscription')

  let picker = await openPicker()
  const billing = picker.getByRole('radiogroup', { name: 'OpenAI billing' })
  await expect(billing.getByRole('radio', { name: 'Subscription' })).toHaveAttribute('aria-checked', 'true')

  // With no key saved, choosing API key asks for one first and switches once it is saved.
  await billing.getByRole('radio', { name: 'API key · add key' }).click()
  const modal = await overlay(page, 'modal')
  const dialog = modal.getByRole('dialog', { name: 'OpenAI API key' })
  await dialog.getByLabel('OpenAI API key').fill('sk-proj-mode-test')
  await dialog.getByRole('button', { name: 'Save key' }).click()
  await expect(dialog.getByRole('status')).toHaveText('● API key saved')
  await dialog.getByRole('button', { name: 'Close' }).click()

  picker = await openPicker()
  const apiBilling = picker.getByRole('radiogroup', { name: 'OpenAI billing' })
  await expect(apiBilling.getByRole('radio', { name: 'API key' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.picker-trigger .access-chip')).toHaveText('API key')
  await expect(picker.getByRole('button', { name: /UI API model/ })).toBeVisible()
  await expect.poll(() => readFile(modeFile, 'utf8')).toContain('"codex": "api"')
  await rocket.capture('provider-access-codex-api')

  // Switching back keeps the key saved, so the next switch to API needs no second paste.
  await apiBilling.getByRole('radio', { name: 'Subscription' }).click()
  await expect(apiBilling.getByRole('radio', { name: 'Subscription' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.picker-trigger .access-chip')).toHaveText('Subscription')
  await expect(picker.locator('.model-option')).toHaveCount(2)
  await expect.poll(() => readFile(modeFile, 'utf8')).toContain('"codex": "subscription"')
  await expect(apiBilling.getByRole('button', { name: 'Manage saved key' })).toBeVisible()
  await rocket.capture('provider-access-codex-subscription')

  await apiBilling.getByRole('radio', { name: 'API key' }).click()
  await expect(picker.getByRole('button', { name: /UI API model/ })).toBeVisible()
})
