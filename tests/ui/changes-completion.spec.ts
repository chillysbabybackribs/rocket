import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect } from './app'

test('file changes arriving after completion keep the app mounted', async ({ rocket }) => {
  const { page, workspace } = rocket
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args])
  await writeFile(join(workspace, 'notes.md'), '# notes-api\n\nA tiny API for plain notes.\n')
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=UI', '-c', 'user.email=ui@test', 'commit', '-q', '-m', 'start')
  await page.locator('.composer-folder').click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('UI check: edit')
  await message.press('Enter')
  await expect(page.locator('.changes-line')).toContainText('Changed 2 files')
  await expect(message).toBeVisible()
  await expect(page.locator('.prose').last()).toContainText('Added a login check')
  await message.fill('UI check: follow-up')
  await message.press('Enter')
  await expect(page.locator('.changes-compact').first()).toContainText('Changed · 2 files')
  await expect(message).toBeVisible()
  // The fixture also fails on renderer exceptions and unexpected console errors.
  await rocket.capture('changes-completion')
})
