import { test } from 'node:test'
import assert from 'node:assert/strict'
import { folderParts } from './folder-path.ts'

test('a folder under home reads ~/parent/ then its name', () => {
  assert.deepEqual(folderParts('/home/ada/Desktop/rocketv1', '/home/ada'), { parent: '~/Desktop/', name: 'rocketv1' })
  assert.deepEqual(folderParts('/home/ada/Desktop/rocketv1/', '/home/ada'), { parent: '~/Desktop/', name: 'rocketv1' })
  assert.deepEqual(folderParts('/home/ada/notes', '/home/ada/'), { parent: '~/', name: 'notes' })
})

test('home itself is ~, and a folder outside home keeps its full path', () => {
  assert.deepEqual(folderParts('/home/ada', '/home/ada'), { parent: '', name: '~' })
  assert.deepEqual(folderParts('/home/adax/work', '/home/ada'), { parent: '/home/adax/', name: 'work' })
  assert.deepEqual(folderParts('/srv', '/home/ada'), { parent: '/', name: 'srv' })
  assert.deepEqual(folderParts('/', '/home/ada'), { parent: '', name: '/' })
})
