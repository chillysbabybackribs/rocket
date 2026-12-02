import assert from 'node:assert/strict'
import test from 'node:test'
import { formatBlockingDialog, formatDialogsForRead } from './browser-dialogs.ts'

test('browser_read notes blocking and answered dialogs', () => {
  assert.match(formatBlockingDialog({ type: 'confirm', message: 'Proceed with demo?' }), /BLOCKING.*answerDialog/)
  assert.match(
    formatDialogsForRead([{ type: 'confirm', message: 'Delete it?', accept: false }]),
    /dismissed.*confirm: Delete it/
  )
})

import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { answerPendingDialog, browserDialogState, onJavascriptDialogOpening, untilBrowserDialog, wireBrowserDialogs } from './browser-dialogs.ts'

function fixture() {
  const contents = new EventEmitter() as EventEmitter & { debugger: EventEmitter & { sendCommand: () => Promise<unknown> }; isDestroyed: () => boolean }
  contents.debugger = Object.assign(new EventEmitter(), { sendCommand: async () => ({}) })
  contents.isDestroyed = () => false
  return contents as unknown as WebContents
}

test('a rejected dialog answer stays pending and is never reported as successful', async () => {
  const contents = fixture()
  onJavascriptDialogOpening(contents, { type: 'confirm', message: 'Keep me visible' })
  contents.debugger.sendCommand = async () => { throw new Error('Protocol failure') }
  await assert.rejects(answerPendingDialog(contents, false), /Protocol failure/)
  assert.equal(browserDialogState(contents).pending?.message, 'Keep me visible')
  assert.deepEqual(browserDialogState(contents).sinceRead, [])
})

test('dialog opening releases a suspended action and closure cancels only its native box', async () => {
  const contents = fixture()
  const other = fixture()
  wireBrowserDialogs(contents)
  wireBrowserDialogs(other)
  let canceled = 0
  let otherCanceled = 0
  ;(contents as unknown as EventEmitter).on('-cancel-dialogs', () => { canceled++ })
  ;(other as unknown as EventEmitter).on('-cancel-dialogs', () => { otherCanceled++ })
  let finish!: () => void
  const note = await untilBrowserDialog(contents, () => new Promise<void>(resolve => {
    finish = resolve
    contents.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Owned by this tab' })
  }))
  assert.match(String(note), /BLOCKING.*Owned by this tab/)
  assert.equal(browserDialogState(other).pending, null)
  contents.debugger.sendCommand = async () => {
    contents.debugger.emit('message', {}, 'Page.javascriptDialogClosed', {})
    return {}
  }
  await answerPendingDialog(contents, false)
  finish()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(canceled, 1)
  assert.equal(otherCanceled, 0)
  assert.equal(browserDialogState(contents).pending, null)
  assert.equal(browserDialogState(contents).sinceRead[0]?.accept, false)
})
