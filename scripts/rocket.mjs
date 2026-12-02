#!/usr/bin/env node
/**
 * Control a running Rocket: shell navigation and chat.send without MCP tools.
 * Reads `.rocket-profile/control-channel.json` (or ROCKET_DATA_DIR) for port and secret.
 *
 *   npm run rocket -- where
 *   npm run rocket -- go chat | browser | tools | library [key=value ...]
 *   npm run rocket -- act pane.focus pane=0
 *   npm run rocket -- shot
 *   npm run rocket -- chat list
 *   npm run rocket -- chat new [--cwd path]
 *   npm run rocket -- send --chat id --provider codex [--model id] [--effort level] [--orchestrate] -- text...
 */
import { resolve } from 'node:path'
import { call, parseFlags, print } from './control.mjs'

const [command, sub, ...rest] = process.argv.slice(2)

try {
  if (!command || command === 'help' || command === '-h') {
    console.log(`Usage: npm run rocket -- <command> …

  where [--chat id] [--line]       Shell state (JSON, or one line with --line)
  go <place> [key=value …]       chat | browser | tools | library
  act <action> [key=value …]     pane.focus, chat.open, library.open, …
  shot                           Save a picture of Rocket's window; prints the PNG paths
  phone status | off
  phone on --phone +15551234567 --chat id --provider name [--model id] [--voice-url URL]
  chat list
  chat new [--cwd path]
  send --chat id --provider name [--model id] [--effort level] [--orchestrate] -- message…`)
    process.exit(0)
  }

  if (command === 'phone') {
    const { params } = parseFlags(rest)
    if (sub === 'status' || sub === 'off') print(await call(sub === 'off' ? 'phone.disable' : 'phone.status'))
    else if (sub === 'on') print(await call('phone.enable', {
      phone: String(params.phone ?? ''), provider: String(params.provider ?? ''), model: params.model ? String(params.model) : null,
      chatId: String(params.chat ?? ''), voiceUrl: String(params['voice-url'] ?? 'https://voice.google.com/u/0/messages')
    }))
    else throw new Error('Use phone status, phone on, or phone off.')
    process.exit(0)
  }

  if (command === 'where') {
    const { params } = parseFlags(process.argv.slice(3))
    const chatId = String(params.chat ?? params.chatId ?? '').trim()
    const result = await call('ui.where', chatId ? { chatId } : {})
    if (params.line) console.log(result.line)
    else print(result)
    process.exit(0)
  }

  if (command === 'go') {
    const place = sub
    if (!place) throw new Error('Give a place: chat, browser, tools, library.')
    const { params } = parseFlags(rest)
    print(await call('ui.go', { place, ...params }))
    process.exit(0)
  }

  if (command === 'act') {
    const action = sub
    if (!action) throw new Error('Give an action name (e.g. pane.focus).')
    const { params } = parseFlags(rest)
    print(await call('ui.act', { action, ...params }))
    process.exit(0)
  }

  if (command === 'shot') {
    print(await call('ui.shot'))
    process.exit(0)
  }

  if (command === 'chat' && sub === 'list') {
    print(await call('chats.list'))
    process.exit(0)
  }

  if (command === 'chat' && sub === 'new') {
    const { params } = parseFlags(rest)
    const cwd = params.cwd ? resolve(String(params.cwd)) : process.cwd()
    print(await call('chat.create', { cwd }))
    process.exit(0)
  }

  if (command === 'send') {
    const { params, positional } = parseFlags(process.argv.slice(3))
    const text = positional.join(' ').trim() || String(params.text ?? '').trim()
    const chatId = String(params.chat ?? params.chatId ?? '').trim()
    const provider = String(params.provider ?? '').trim()
    if (!chatId || !provider || !text) throw new Error('send needs --chat, --provider, and a message (after -- or --text).')
    await call('chat.send', {
      chatId,
      provider,
      model: params.model ? String(params.model) : null,
      effort: params.effort ? String(params.effort) : null,
      text,
      orchestrate: params.orchestrate === true || params.orchestrate === 'true'
    })
    process.exit(0)
  }

  throw new Error(`Unknown command "${command}". Run npm run rocket -- help.`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
