import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { oneLine } from './json.ts'

// The few things the app asks of git, so that models never have to: what a folder's files look
// like at a moment (a snapshot), what changed between two such moments, and a commit of exactly
// the files a turn changed. Snapshots are trees written through an index of the app's own, so
// the user's index, staged changes and branch are never touched by taking one.

const TIMEOUT_MS = 15_000
const WORKSPACE_PROFILE = '.rocket-profile'
/** States in which a commit would land in the middle of something the user is doing by hand. */
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply']

function git(top: string, args: string[], options: { input?: string; env?: Record<string, string>; pathspecMagic?: boolean } = {}): Promise<string> {
  return new Promise((done, fail) => {
    // Paths are passed as they are: a file named `a[1].ts` is that file, not a pattern.
    const pathspecFlags = options.pathspecMagic ? [] : ['--literal-pathspecs']
    const child = execFile('git', [...pathspecFlags, '-C', top, ...args], {
      timeout: TIMEOUT_MS, maxBuffer: 32_000_000, env: { ...process.env, ...options.env }
    }, (error, stdout, stderr) => (error ? fail(new Error(oneLine(stderr || error.message, 300))) : done(stdout)))
    // A git that exits before reading its input reports why itself; the broken pipe adds nothing.
    child.stdin?.on('error', () => {})
    child.stdin?.end(options.input ?? '')
  })
}

/**
 * The first `limit` characters of a git command's output, and whether there was more. Git is
 * stopped once the limit is passed, so a turn that rewrote megabytes of generated files costs a
 * bounded read instead of failing on a full buffer.
 */
function gitHead(top: string, args: string[], limit: number): Promise<{ text: string; more: boolean }> {
  return new Promise((done, fail) => {
    const child = spawn('git', ['--literal-pathspecs', '-C', top, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks: string[] = []
    let length = 0
    let more = false
    let stderr = ''
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (more) return
      chunks.push(chunk)
      length += chunk.length
      if (length > limit) {
        more = true
        child.kill()
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { if (stderr.length < 4_000) stderr += chunk })
    child.on('error', (error) => {
      clearTimeout(timer)
      fail(error)
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (more || code === 0) return done({ text: chunks.join(''), more })
      fail(new Error(oneLine(stderr || (signal ? `git was stopped (${signal})` : `git exited with ${code}`), 300)))
    })
  })
}

const nul = (text: string): string[] => text.split('\0').filter(Boolean)

// A folder's repository does not move while the app runs, and every message asks for it several
// times, each a git spawn. Only a found root is kept: a folder outside any repository is asked
// again, so a `git init` made later is seen.
const roots = new Map<string, string>()

/** The top of the repository a folder is in, or null when it is in none. A home folder is never treated as a project. */
export async function repoRoot(cwd: string): Promise<string | null> {
  const known = roots.get(cwd)
  if (known) return known
  try {
    const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
    if (!top || top === homedir()) return null
    roots.set(cwd, top)
    return top
  } catch {
    return null
  }
}

async function gitPath(top: string, name: string): Promise<string> {
  return resolve(top, (await git(top, ['rev-parse', '--git-path', name])).trim())
}

/** The working tree as it stands, as a tree id: every file git tracks or would track. Null when it cannot be taken. */
export async function snapshot(top: string): Promise<string | null> {
  try {
    // An index kept between snapshots, so only files that changed since the last one are read again.
    const index = await gitPath(top, 'rocket-index')
    if (!existsSync(index)) await copyFile(await gitPath(top, 'index'), index).catch(() => {})
    const env = { GIT_INDEX_FILE: index }
    // Older private indexes may already contain profile files. Drop them without reading or
    // changing the on-disk profile, then exclude the directory even when it is not ignored.
    await git(top, ['rm', '--cached', '-rfq', '--ignore-unmatch', '--', WORKSPACE_PROFILE], { env })
    await git(top, ['add', '-A', '--', '.', `:(top,exclude,literal)${WORKSPACE_PROFILE}`], { env, pathspecMagic: true })
    return (await git(top, ['write-tree'], { env })).trim() || null
  } catch {
    return null
  }
}

/** The files that differ between two snapshots, relative to the top. */
export async function changedBetween(top: string, before: string, after: string): Promise<string[]> {
  if (before === after) return []
  return nul(await git(top, ['diff', '--name-only', '-z', '--no-renames', before, after]))
}

/** How much of a turn's patch is kept; past this a turn has rewritten more than anyone reads in a panel. */
export const PATCH_LIMIT = 2_000_000

/** The unified diff of these files between two snapshots, cut to `PATCH_LIMIT` with `truncated` saying so. */
export async function patchBetween(top: string, before: string, after: string, paths: string[]): Promise<{ patch: string; truncated: boolean }> {
  if (before === after || !paths.length) return { patch: '', truncated: false }
  // `git diff` has no --pathspec-from-file; the paths go on the command line, literal under --literal-pathspecs.
  const { text, more } = await gitHead(top, ['diff', '--no-color', '--no-renames', '--no-ext-diff', before, after, '--', ...paths], PATCH_LIMIT)
  if (!more) return { patch: text, truncated: false }
  // Cut at a file boundary, so what is shown is whole files.
  const cut = text.lastIndexOf('\ndiff --git ', PATCH_LIMIT)
  return { patch: text.slice(0, cut > 0 ? cut : PATCH_LIMIT), truncated: true }
}

/** The paths among `paths` that exist in a snapshot. */
export async function pathsIn(top: string, tree: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return []
  const listed = nul(await git(top, ['ls-tree', '-r', '-z', '--name-only', tree, '--', ...paths]))
  const wanted = new Set(paths)
  return listed.filter((path) => wanted.has(path))
}

/**
 * Put files back as a snapshot has them, in the working tree only: the user's index is not
 * touched. Files the snapshot does not hold are removed; those are the ones made after it.
 */
export async function restoreFrom(top: string, tree: string, paths: string[]): Promise<void> {
  const kept = await pathsIn(top, tree, paths)
  if (kept.length) await git(top, ['restore', `--source=${tree}`, '--worktree', '--', ...kept])
  const keptSet = new Set(kept)
  for (const path of paths) if (!keptSet.has(path)) await rm(resolve(top, path), { force: true })
}

/** Why a commit should not be made right now, or null when one can be. */
export async function commitBlocker(top: string): Promise<string | null> {
  for (const name of IN_PROGRESS) if (existsSync(await gitPath(top, name))) return `a ${name.replace(/_HEAD|_LOG/, '').toLowerCase()} is in progress`
  return git(top, ['symbolic-ref', '-q', 'HEAD']).then(() => null, () => 'HEAD is not on a branch')
}

/**
 * Commit these files, and only these, as they now stand: whatever else is changed or staged in
 * the repository is left exactly as it is. Returns the files committed, which is none when they
 * hold nothing new. Hooks are not run: this is the app keeping a record, not a person publishing.
 */
export async function commitPaths(top: string, paths: string[], message: string): Promise<string[]> {
  const wanted = new Set(paths.filter(path => path !== WORKSPACE_PROFILE && !path.startsWith(`${WORKSPACE_PROFILE}/`)))
  if (!wanted.size) return []
  const status = nul(await git(top, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']))
    .filter((entry) => wanted.has(entry.slice(3)))
  const dirty = [...new Set(status.map((entry) => entry.slice(3)))]
  if (!dirty.length) return []
  // A file already deleted from both the index and the folder ("D ") matches nothing for `add`,
  // which then refuses the whole list; the commit below takes its deletion from the pathspec alone.
  const toAdd = [...new Set(status.filter((entry) => !entry.startsWith('D ')).map((entry) => entry.slice(3)))]
  const fromInput = ['--pathspec-from-file=-', '--pathspec-file-nul']
  if (toAdd.length) await git(top, ['add', '-A', ...fromInput], { input: toAdd.join('\0') })
  await git(top, ['commit', '-q', '--no-verify', '-m', message, ...fromInput], { input: dirty.join('\0') })
  return dirty
}
