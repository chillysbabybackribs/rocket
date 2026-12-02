import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, openAddMenu, overlay } from './app'

// The real host watcher and renderer use a local response fixture in a marked profile. No Google
// requests, SMS sends or real provider turns occur in this isolated profile.
test('remote control continues the existing chat and sends only completed replies', async ({ rocket }) => {
  const { page, profile, origin } = rocket
  const pane = page.locator('.pane').first()
  await pane.getByRole('textbox', { name: 'Message', exact: true }).fill('A continuing conversation\nUI check: good evening')
  await pane.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(pane.locator('.prose').last()).toContainText('Good evening.')
  const firstRequest = await rocket.request()
  const originalTitle = await pane.getByRole('tab', { selected: true }).textContent()
  const channel = JSON.parse(await readFile(join(profile, 'control-channel.json'), 'utf8'))
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(`http://127.0.0.1:${channel.port}/control/${channel.secret}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, params })
    })
    const body = await response.json()
    if (!body.ok) throw new Error(body.error)
    return body.result
  }
  const browser = (op: Record<string, unknown>) => call('browser.op', { op })
  const phone = '+15551234567'
  const row = (id: string, at: number, text: string, direction = 10) => {
    const message: unknown[] = Array(30).fill(null)
    message[0] = id; message[1] = at; message[4] = direction; message[9] = text; message[15] = phone; message[29] = `t.${phone}`
    return message
  }
  const originalChat = (await call('ui.where')).where.panes[0].chatId
  const originalCount = (await call('chats.list')).length
  const threadUrl = `${origin}/u/0/messages?itemId=${encodeURIComponent(`t.${phone}`)}`
  const old = row('old', Date.now() - 60_000, 'Do not run this old message')
  const initial = [[[`t.${phone}`, 1, [old]]]]
  const home = (await browser({ op: 'tabs' }))[0].id
  const tab = await browser({ op: 'open', url: null, chat: null, background: false })
  const tabId = tab.id
  expect(typeof tabId).toBe('string')
  await browser({ op: 'route', tab: tabId, chat: null, pattern: `${origin}/u/0/messages*`, action: {
    status: 200, headers: { 'Content-Type': 'text/html' }, body: `<title>Voice fixture</title><textarea placeholder="Type a message"></textarea><input type="file" accept="image/jpeg, image/png, image/gif, image/bmp" multiple><button aria-label="Send message">Send</button><script>
      window.phoneFixture=${JSON.stringify(initial)};window.sent=[];
      window.gapi={client:{request:async()=>({status:200,body:JSON.stringify(window.phoneFixture)})}};
      const picker=document.querySelector('input[type=file]'),button=document.querySelector('button');
      picker.onchange=()=>button.setAttribute('aria-label',picker.files.length?'Send message with an attachment':'Send message');
      button.onclick=()=>{
        const input=document.querySelector('textarea'),image=picker.files[0];window.sent.push(image?'image '+image.name+' '+image.size:input.value);
        const m=Array(30).fill(null);m[0]='sent-'+window.sent.length;m[1]=Date.now();m[4]=11;m[9]=image?'MMS Sent':input.value;m[15]=${JSON.stringify(phone)};m[29]=${JSON.stringify(`t.${phone}`)};
        if(image)m[14]=['','',[['image/png',m[0]+'-1',1]]];
        window.phoneFixture[0][0][2].unshift(m);input.value='';picker.value='';button.setAttribute('aria-label','Send message');
      };
      </script><h1>Controlled Voice messages</h1>`
  } })
  await browser({ op: 'goto', tab: tabId, chat: null, url: threadUrl })
  await browser({ op: 'activate', tab: home, chat: null })
  // Remote control lives at the head of the chat, not in the composer or its + menu.
  const addMenu = await openAddMenu(page)
  await expect(addMenu.getByRole('menuitem', { name: /Remote control/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  const phoneButton = pane.locator('.chat-head').getByRole('button', { name: 'Remote control', exact: true })
  await expect(pane.locator('.composer-bar .composer-phone, .composer-bar .composer-folder')).toHaveCount(0)
  await expect(phoneButton).toHaveAttribute('aria-pressed', 'false')
  await rocket.capture('phone-button-off')
  await phoneButton.click()
  const modal = await overlay(page, 'modal')
  await expect(modal.getByRole('dialog', { name: 'Remote control' })).toBeVisible()
  await modal.getByLabel('Your phone number').fill(phone)
  await rocket.capture('phone-setup')
  await modal.getByRole('button', { name: 'Turn on', exact: true }).click()
  await expect(pane.getByRole('tab', { selected: true })).toHaveText(originalTitle!)
  expect((await call('phone.status')).chatId).toBe(originalChat)
  expect((await call('chats.list')).length).toBe(originalCount)
  await expect(phoneButton).toContainText('waiting for a text')
  await expect(phoneButton).toHaveAttribute('aria-pressed', 'true')
  await expect(phoneButton).toHaveClass(/is-on/)
  await rocket.capture('phone-button-on')
  expect((await call('phone.status')).pending).toBe(0)
  expect((await browser({ op: 'tabs' })).find((entry: { active: boolean }) => entry.active).id).toBe(home)
  const incoming = row('new', Date.now() + 100, 'UI check: good evening')
  const outgoing = row('out', Date.now() + 101, 'Do not run outgoing', 11)
  await browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: `window.phoneFixture=${JSON.stringify([[[`t.${phone}`, 1, [outgoing, incoming, old]]]])}; true` })
  await expect(page.locator('.prose').last()).toContainText('Good evening.', { timeout: 25_000 })
  await expect(page.locator('.user-bubble')).toHaveCount(2)
  await expect.poll(async () => browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: 'window.sent' }), { timeout: 25_000 }).toEqual(['Good evening.'])
  const secondRequest = await rocket.request()
  expect(secondRequest.sessionId).toBe(firstRequest.sessionId ?? 'ui-claude-' + originalChat)
  await rocket.capture('phone-received')
  // A reply that links a local image sends its text, then the picture through the file input.
  const picture = row('picture', Date.now() + 200, 'UI check: phone image')
  await browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: `window.phoneFixture[0][0][2].unshift(${JSON.stringify(picture)}); true` })
  await expect(page.locator('.prose').last()).toContainText('Here is the window.', { timeout: 25_000 })
  await expect.poll(async () => browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: 'window.sent' }), { timeout: 25_000 })
    .toEqual(['Good evening.', 'Here is the window.', 'image phone-shot.png 70'])
  expect((await call('phone.status')).error).toBeNull()
  // A picture texted from the phone arrives on the user's message, like one pasted in the composer.
  const texted = row('texted', Date.now() + 300, 'What is this?')
  texted[14] = ['', '', [['image/png', 'texted-1', 1]]]
  await browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: `window.phoneFixture[0][0][2].unshift(${JSON.stringify(texted)}); true` })
  await expect(page.locator('.prose').last()).toHaveText('Received 1 image(s).', { timeout: 25_000 })
  await expect(page.locator('.user-message').last().locator('.image-attachments .image-thumbnail img')).toHaveCount(1)
  await expect(page.locator('.user-message').last()).toContainText('What is this?')
  expect(JSON.parse(await readFile(join(profile, 'ui-request.json'), 'utf8')).attachments).toMatchObject([{ kind: 'image', name: 'phone-image.png' }])
  await expect.poll(async () => (await browser({ op: 'eval', tab: tabId, chat: null, background: true, expression: 'window.sent' })).at(-1), { timeout: 25_000 }).toBe('Received 1 image(s).')
  await rocket.capture('phone-image-received')
  // npm run rocket -- shot: a picture of the window a model can link in that reply.
  const shot = await call('ui.shot')
  expect(shot.images.length).toBeGreaterThan(0)
  for (const image of shot.images) expect((await readFile(image.path)).subarray(1, 4).toString()).toBe('PNG')
  await phoneButton.click()
  await modal.getByRole('button', { name: 'Turn off', exact: true }).click()
  await expect(phoneButton).toHaveAttribute('aria-pressed', 'false')
  await expect(phoneButton).not.toContainText('Remote control')
  expect((await call('phone.status')).enabled).toBe(false)
  await rocket.restart()
  await expect(rocket.page.locator('.chat-head .composer-phone')).toHaveAttribute('aria-pressed', 'false')
  await expect(rocket.page.locator('.user-bubble')).toHaveCount(4)
  await rocket.capture('phone-off-restored')
  const saved = JSON.parse(await readFile(join(profile, 'phone.json'), 'utf8'))
  delete saved.version
  delete saved.config.chatId
  saved.config.cwd = profile
  await writeFile(join(profile, 'phone.json'), JSON.stringify(saved))
  await rocket.restart()
  await rocket.page.locator('.pane').first().getByRole('button', { name: 'Remote control', exact: true }).click()
  const migratedModal = await overlay(rocket.page, 'modal')
  await expect(migratedModal.getByLabel('Your phone number')).toHaveValue(phone)
  await expect(migratedModal.getByText(/could not be restored/)).toHaveCount(0)
  await expect(migratedModal.getByRole('button', { name: 'Turn on', exact: true })).toBeEnabled()
  await rocket.capture('phone-migrated')
})
