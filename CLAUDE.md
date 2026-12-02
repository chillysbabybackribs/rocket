# Rocket

An Electron app (Linux, personal tool) that owns its chats (up to four panes), their tools and an
embedded browser, and lends each message to Claude, Codex, Cursor or Antigravity through their CLIs.
`README.md` has the architecture; read it before changing how the processes talk to each other.

## Commands

```sh
npm run typecheck   # tsc, no emit
npm test            # host/renderer unit tests and UI subprocess cleanup regression tests
npm run check:files # production TS/TSX line ceiling (1,400 lines; tests excluded)
npm run check       # hygiene + typecheck + unit tests
npm run check:ui    # build + unit tests + isolated Electron UI check, no real model turns
npm run dev         # the app, rebuilding on change (ROCKET_NO_SANDBOX=1 if the sandbox helper is not set up)
npm run open -- <path or URL>   # open it inside the running app (browser tab or artifact panel)
npm run browser -- help         # every browser verb (read, click, shot, net, cdp, …) from the shell
npm run rocket -- where         # the running shell's place; go, act and shot drive it (README)
USAGE=1 TURNS=0 npm run check:live -- claude cursor   # real CLIs, usage readings only
npm run check:live -- claude codex                    # a real conversation; spends subscription usage
```

- Run the checks once, when the change set is finished, not after each edit: a large change is
  edited in many steps, and a check run after each one repeats the same slow work. Do not run the
  same check twice without an edit in between. `npm run check` also enforces the 1,400-line source
  ceiling; split production TS/TSX files by responsibility before they cross it.
- Ask before any check that sends model turns. Prefer `npm run check:ui`: it uses controlled
  responses, fresh profiles and a private display (see README). For manual UI checks set
  `ROCKET_USER_DATA=<dir>` so real chats are untouched, and `ROCKET_CAPTURE` for a picture.
- Anything made for the user to look at (mockup, capture, report) is opened with `npm run open`,
  never `xdg-open` or an outside browser. Show a mockup in `docs/mockups`, cloned from the running
  shell as DESIGN.md requires, and get it agreed before building a UI change. Make checks visible:
  `npm run check:ui -- --visible`, or open the captures.

## Finishing a change

- Before editing, find everything the change reaches: callers (grep them), the types in
  `src/shared/types.ts`, tests beside the file, the app map, the README section, adapter headers.
- Pick the check that proves the change, not just that it compiles: typecheck and `npm test` for
  everything; the matching `tests/ui/*.spec.ts` through `npm run check:ui -- <spec>` for anything
  the user sees, then look at its capture; a restart of Rocket for `src/main` and `src/host`.
  Run each of these once at the end, not once per edit. Also run the full `npm run check:ui`
  regularly, not only the matching spec: a failing spec is fixed or reported with its cause, never
  deleted or skipped.
- A failing check is part of the task. Fix it or say exactly what still fails and why.
- Before replying, reread the user's message and confirm every part is done, then say what
  changed, what the checks showed and what was not checked.

## Where things are

- `src/shared/types.ts`: every type that crosses a process boundary. Change the protocol here first.
- `src/host/`: the agent host, a utility process. `hub.ts` runs turns, `store.ts` is the SQLite
  transcript, `handoff.ts` builds what a provider is told about turns it missed.
- `src/host/providers/`: one adapter per provider behind `provider.ts`. Each file's header lists
  the CLI behaviour it depends on, with the version and date it was verified.
- `src/host/tools/`: the app's tools, served to all providers by one loopback MCP server
  (`research.ts` and `youtube-transcript.ts` for `web_read` and YouTube captions).
- `src/shared/app-map.ts`: the hand-written map of the shell's places and actions;
  `src/renderer/src/app-map.ts` is the one dispatcher behind the UI's buttons and main's `uiMap`
  op (used for the live "Where you are" line). A panel or button a model may need goes in the map,
  with its state in `store.ts`, not in component state.
- `src/host/agent-situation.ts`: the `<agent-environment>` block ahead of every message.
- `src/host/workspace.ts`: the file map and saved notes a new session is told about its folder.
- `src/host/teamwork.ts`, `git.ts`: what a model is told about others in the folder, and the
  commit the app makes of a turn's changes.
- `src/shared/sources.ts`: a turn's sources record (pages opened against pages cited).
- `src/host/library.ts`, `src/shared/library.ts`: the library shelf and previews, shared by
  `LibraryPanel.tsx` and the renderer `library.*` host APIs (filters match the app map `library`
  place).
- `src/host/journal.ts`: errors, slow turns and model notes (`journal.jsonl`); see Self-check.
- `src/host/orchestrator.ts`: continuous orchestration (`docs/orchestrator.md`).
- `src/host/browser-jobs.ts` and `src/host/tools/collection.ts`: structured browser and HTTP jobs
  behind the `browser_jobs` tool. `src/host/control-channel.ts` with `scripts/rocket.mjs` and
  `scripts/browser.mjs` is how the shell, not a model tool, drives Rocket and its browser.
- `src/host/behavior.ts`: the shared `behavior.md` summary that every turn is given.
- `src/host/fill.ts` and `src/main/page-fill.ts` (Fill with Rocket), `src/host/delegate.ts`
  (Orchestrate workers), `src/host/image.ts` and `src/host/tools/image.ts` (`generate_image`).
- `src/host/phone.ts`, `src/host/phone-voice.ts`: Google Voice remote control (intake, replies,
  image texts); UI in `PhoneSetup.tsx`, app-map `phone.*` actions.
- `src/host/ui-test.ts`: the fixture that replaces every provider adapter in UI checks, so no real
  CLI starts.
- `src/main/`: the window, browser tabs (`browser-pane.ts`) and the browser tools' hands
  (`browser-agent.ts`, `browser-page-lib.ts`, `browser-json-attach.ts`), context menus and Google
  reverse image search (`edit-context-menu.ts`, `google-image-upload.ts`). `cookie-import.ts`
  brings in the user's logged-in sessions from their OS browser.
- `src/renderer/`: React UI. `store.ts` is the client state.

## Rules

- Crop, zoom, resize and inspect screenshots with deterministic tools (Pillow, ImageMagick).
  Keep the original, save a separate output, inspect it, open it with `npm run open`. Never use
  generative reconstruction or invent missing text unless the user explicitly asks for it.
- The SQLite transcript is the conversation. A provider's session is a cache: resume it and hand
  over only the turns it missed. No full-history replay except after a lost session.
- Agent work stays in the host process. Nothing that talks to a provider or the store runs in
  main or the renderer, and chat traffic never passes through main.
- An adapter knows nothing about other providers, the store or the renderer. The hub knows
  nothing about how any provider works.
- In the browser, anything that opens near the page (dropdowns, menus) overlays it in a view of
  its own. Never move or resize the page to make room.
- Model lists and usage are read live from the provider, never hardcoded.
- Every On tool's schema is in every session's prompt; the Tools panel sets each tool On, Deferred
  or Off per provider (`src/shared/tool-settings.ts`). What a model should simply know goes ahead
  of the user's message (tabs, file map, notes); add a tool only for something a model must do.
- There is no plan or to-do UI anywhere. A model breaks a request down and carries it out itself;
  quality comes from execution guidance and checks, not from a visible plan (`tests/ui/plan.spec.ts`).
- Research: combine native provider search, direct HTTP, session requests, page reads and
  screenshots according to the task; no mandatory acquisition order. Recover PDFs from saved paths
  and try other primary sources after a block. Never count a challenge or failed fetch as read.
- A tool never cuts its own result. It returns everything; the registry (`src/host/tools/registry.ts`)
  saves a long text to a file and gives the model its head, outline and path to grep. A view that is
  partial by design says what it left out and how to get the rest.
- Provider payloads are `unknown`: read them through `recordOf` / `stringOf` in `src/host/json.ts`.
- When a CLI's behaviour is learned or re-verified, record it in that adapter's header with the
  CLI version and date; fix the header with the code when it changes.
- Keep the README current with the code in the same change.
- Git stays out of the chat: do not commit, stage, branch or push, or mention git or commits
  unless asked. Inside Rocket the app commits each turn's changes itself (`src/host/git.ts`).
- Publishing to a public remote is a separate step the user asks for, and it is verified before it
  happens. Build the candidate in a clean clone or worktree, not the shared folder, so other chats'
  edits stay out. Check every revision the remote would newly receive, not just the tip: browser
  profiles (`.rocket-profile/`), chat databases, cookies, tokens, captures, photos and other local
  files can sit in earlier commits. Rocket's turn commit once swept the profile in. After the push,
  confirm the public branch and README.
- Other assistants may be editing this folder. Re-read a file before changing it if it may have
  moved, and say so if someone else's change looks wrong rather than undoing it.
- When waiting on another chat or a tool, react to its real completion signal, never a fixed delay,
  and stop any monitor before ending the turn.

## Style

- TypeScript, ES modules, imports with the `.ts` extension, no semicolons, single quotes.
- Comments say why, in plain sentences, at the head of a file and above anything surprising.
- Stream translation is a pure class (`TurnTranslator`, `UpdateTranslator`, `StepTranslator`) so
  it can be tested without a CLI. Tests sit beside the file they test.
- User-facing errors are full sentences that say what to do next.

## Self-check

With `ROCKET_SELF_CHECK=1` you have `rocket_check`, `rocket_diagnostics` and `rocket_note`. When
the app misbehaves, runs slow, or a `<self-check>` line appears ahead of a message, read the
journal before guessing. Anything you notice but were not asked to fix goes in `rocket_note` with
what you saw, the likely cause and the change you would make. Edit code only for what was asked
or a clear defect in code you are already changing; propose anything larger in the chat. After a
self-edit call `rocket_check` (typecheck and tests) and read `rocket_diagnostics`. Keep this
section and the README's Self-check section current when the journal, its tools or nudges change.
