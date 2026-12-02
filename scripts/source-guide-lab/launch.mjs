import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {dirname,resolve} from 'node:path'
import {electronEnv} from '../electron-env.mjs'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const proc=spawn(resolve(root,'node_modules/electron/dist/electron'),[resolve(root,'scripts/source-guide-lab/main.mjs')],{cwd:root,env:electronEnv(),stdio:'inherit'})
proc.on('exit',code=>process.exitCode=code??1)
