#!/usr/bin/env node
// Launches electron-vite (dev or preview) with an environment Electron can start cleanly in;
// electron-env.mjs says why the scrub and the platform flag are needed.
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronEnv, electronPlatformArgs } from './electron-env.mjs'
import { ensureElectronSandbox } from './electron-sandbox.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const bin = join(root, 'node_modules', '.bin', 'electron-vite')
const env = electronEnv()
ensureElectronSandbox(env)
// electron-vite hands everything after `--` to Electron.
const platform = electronPlatformArgs(env)
const args = process.argv.slice(2)
if (platform.length) args.push(...(args.includes('--') ? [] : ['--']), ...platform)
const child = spawn(bin, args, { cwd: root, env, stdio: 'inherit' })
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
