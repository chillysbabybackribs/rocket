# Rocket

**One workspace for Claude, Codex, Cursor and Antigravity.** Keep one conversation and choose which provider answers each message. Use your existing provider subscription, or configure an API key where supported.

Rocket is a desktop app with its own chats, embedded browser and tools. Switch models or providers as you work; the conversation stays in Rocket.

![Rocket chat and embedded browser](site/assets/shots/chat.webp)

*Rocket’s chat workspace and browser. Product view with staged example content.*

## Use one provider, or move between all four

Choose a single provider and stay with it, or switch between Claude, Codex, Cursor and Antigravity in the same chat. Rocket keeps the transcript, so the next provider can continue with the conversation context it needs.

![Rocket composer and provider selector](site/assets/shots/composer.webp)

*Choose a provider and model from the chat composer.*

Sign in through a provider CLI with your own account, or use an API key for providers that support API-key access. Subscription usage and model availability are read from the provider when available; API usage is billed by that provider.

## What’s included

- **Multi-provider chats:** separate chats, up to four panes, and provider or model selection for each message.
- **Embedded browser:** browse alongside a chat and use Rocket’s browser tools in the same workspace.
- **Tools and files:** give providers access to Rocket tools, project files and saved notes.
- **Optional orchestration:** ask one provider to delegate work to other providers and review their results.

![Rocket’s provider tools](site/assets/shots/tools.webp)

*The Tools panel controls which tools providers can use.*

## Get started

Rocket currently targets Linux and requires Node.js 24. Install the command-line providers you want to use and sign in, or configure a supported API key in Rocket.

```sh
npm install
npm run dev
```

Other useful commands:

```sh
npm run preview     # build and launch the production app
npm run check       # source checks, TypeScript and unit tests
npm run check:ui    # isolated desktop UI checks; no real model turns
```

Provider CLI commands: `claude`, `codex`, `cursor-agent`, and `agy`. Install only the providers you plan to use.

## How it works

Rocket owns the conversation transcript. Each provider runs through its own adapter, so you can hand the next message to a different provider without starting a new chat. The embedded browser and chat workspace live in the Rocket desktop app.

## Project status

Rocket is an actively developed personal project. Setup and provider behavior can change; consult the source and project documentation for current implementation details.
