import assert from 'node:assert/strict'
import test from 'node:test'
import { screenshotPaths } from './screenshots.ts'

test('a read of an image file is a screenshot the model looked at', () => {
  assert.deepEqual(screenshotPaths({ kind: 'read', label: '/home/me/.artifacts/shot.png', output: '' }), ['/home/me/.artifacts/shot.png'])
  assert.deepEqual(screenshotPaths({ kind: 'read', label: 'docs/mockups/a.JPG', output: '' }), ['docs/mockups/a.JPG'])
  assert.deepEqual(screenshotPaths({ kind: 'read', label: 'src/host/store.ts', output: '' }), [])
})

test('every image path a call printed is a screenshot, in order and each once', () => {
  const output = '{\n  "tab": "t8",\n  "file": "/home/me/.config/Rocket/browser-results/1792554169902.png"\n}'
  assert.deepEqual(screenshotPaths({ kind: 'command', label: 'npm run browser -- shot --tab t8 --png', output }), ['/home/me/.config/Rocket/browser-results/1792554169902.png'])
  assert.deepEqual(screenshotPaths({ kind: 'mcp', label: 'shot', output: 'saved ./first.png then saved=/tmp/second.webp. again /tmp/second.webp' }), ['./first.png', '/tmp/second.webp'])
})

test('a command that only names an image in its own line, or prints none, is not a screenshot', () => {
  assert.deepEqual(screenshotPaths({ kind: 'command', label: 'convert a.png -crop 10x10 b.png', output: '' }), [])
  assert.deepEqual(screenshotPaths({ kind: 'command', label: 'ls', output: 'notes.pngx\nstyles.css' }), [])
})

test('an image URL or a name in code that a call printed is not a screenshot', () => {
  const output = '"file": "/home/me/browser-results/1.jpg"\n"url": "https://preview.redd.it/4pnn.jpeg?width=640"'
  assert.deepEqual(screenshotPaths({ kind: 'command', label: 'npm run browser -- shot; npm run browser -- net', output }), ['/home/me/browser-results/1.jpg'])
  assert.deepEqual(screenshotPaths({ kind: 'read', label: 'src/main/browser-agent.ts', output: 'if (op.png || op.full) return' }), [])
})
