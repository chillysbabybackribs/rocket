import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

const ROOT = new URL('../src/', import.meta.url)
const MAX_LINES = 1_400
const FILE_EXTENSIONS = new Set(['.ts', '.tsx'])
const TEST_FILE = /\.(test|spec)\.tsx?$/

async function sourceFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await sourceFiles(path))
    else if (entry.isFile() && FILE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf('.'))) && !TEST_FILE.test(entry.name)) files.push(path)
  }
  return files
}

const oversized = []
for (const path of await sourceFiles(ROOT.pathname)) {
  const text = await readFile(path, 'utf8')
  const lines = text.length === 0 ? 0 : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
  if (lines > MAX_LINES) oversized.push({ path: relative(new URL('../', import.meta.url).pathname, path), lines })
}

if (oversized.length) {
  console.error(`Source files must stay at or below ${MAX_LINES} lines. Split by responsibility:`)
  for (const file of oversized) console.error(`  ${file.path}: ${file.lines} lines`)
  process.exitCode = 1
} else {
  console.log(`Source file size check passed (maximum ${MAX_LINES} lines; tests excluded).`)
}
