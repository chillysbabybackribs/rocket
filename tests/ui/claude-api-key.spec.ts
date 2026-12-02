import { test, expect, overlay } from './app'
import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

test('Claude API key can be saved, replaced and removed from the provider picker', async ({ rocket }) => {
  const { page, profile } = rocket
  await page.locator('.picker-trigger').click()
  const picker = await overlay(page, 'menu')
  const providerPicker = picker.getByRole('dialog', { name: 'Provider and model' })
  await providerPicker.getByRole('tab', { name: 'Claude', exact: true }).click()
  await providerPicker.getByRole('button', { name: 'Add an API key' }).click()

  const modal = await overlay(page, 'modal')
  const dialog = modal.getByRole('dialog', { name: 'Claude API key' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('status')).toHaveText('○ No API key')
  await rocket.capture('claude-api-key-dialog')
  await dialog.getByLabel('Anthropic API key').fill('sk-ant-test-secret')
  await dialog.getByRole('button', { name: 'Save key' }).click()
  await expect(dialog.getByRole('status')).toHaveText('● API key saved')

  const keyFile = join(profile, 'claude-api-key')
  await expect.poll(() => readFile(keyFile, 'utf8')).toBe('sk-ant-test-secret\n')
  expect((await stat(keyFile)).mode & 0o777).toBe(0o600)
  const keyInput = dialog.getByLabel('Anthropic API key')
  await expect(keyInput).toHaveValue('••••••••••••••••')
  await expect(keyInput).toHaveAttribute('type', 'password')
  await rocket.capture('claude-api-key-saved-masked')
  await dialog.getByRole('button', { name: 'Show key' }).click()
  await expect(keyInput).toHaveValue('sk-ant-test-secret')
  await expect(keyInput).toHaveAttribute('type', 'text')
  await dialog.getByRole('button', { name: 'Hide key' }).click()
  await expect(keyInput).toHaveValue('••••••••••••••••')
  await expect(keyInput).toHaveAttribute('type', 'password')
  await dialog.getByRole('button', { name: 'Replace key' }).click()
  await dialog.getByLabel('Anthropic API key').fill('sk-ant-replacement')
  await dialog.getByRole('button', { name: 'Save replacement' }).click()
  await expect.poll(() => readFile(keyFile, 'utf8')).toBe('sk-ant-replacement\n')
  await dialog.getByRole('button', { name: 'Remove key' }).click()
  await expect(dialog.getByRole('status')).toHaveText('○ No API key')
  await expect.poll(() => access(keyFile).then(() => true, () => false)).toBe(false)
})
