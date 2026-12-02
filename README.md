# Rocket

One chat, many agents. Rocket is an Electron app that owns the conversation and an embedded
browser, and lends each message to whichever provider you pick: Claude, Codex, Cursor or
Antigravity. You can switch provider on every message; they all share the same chat. Older design
references live in `docs/mockups/` and show the app at different stages of development.

## Run

Use Node.js 24 on Linux. Install and sign in to the provider CLIs you want to use.

```sh
npm install
npm run dev        # development, with rebuild on change
npm run preview    # production build, then launch
npm test           # unit tests, beside the files they test
npm run check      # file-size hygiene, typecheck and unit tests
npm run check:ui   # build, unit tests, then the isolated desktop self-check
npm run open -- README.md   # open a file or URL inside the running app
```

Rocket runs one instance per profile. `npm run open -- <path or URL>` hands its argument to the
running app (or starts one), which opens it as a chat link would: a page or HTML file in a
browser tab, a text file in the artifact panel. Mockups and reports made for you belong here,
not in an outside browser.

### Browser JavaScript dialogs

Tab IDs (`t1`, `t2`, …) are assigned at creation, not by their current position in the tab strip.
A native JavaScript dialog belongs to the tab that raised it, but Electron displays it over the
shared window, which may be showing another tab. The browser tab context reports its owning tab.
Actions that raise a dialog return a blocking notice so the model can use the existing
`browser_read` tool with `answerDialog: true` (OK) or `false` (Cancel). Dialogs stay open until
answered. Answers are recorded only after the protocol succeeds, and Rocket cancels Electron's
native box after the protocol closes the dialog. This relies on an internal Electron event,
`-cancel-dialogs`, that was checked on Electron 44; it is not yet rechecked on the Electron
version in `package.json` (45.5.0).

### Control channel

While Rocket is running, `npm run rocket --` talks to a local authenticated control channel
(`<profile>/control-channel.json`, implemented in `src/host/control-channel.ts` and
`scripts/rocket.mjs`). Use it to read shell state and drive the UI without MCP tools:

```sh
npm run rocket -- where [--chat id] [--line]
npm run rocket -- go chat | browser | tools | library [key=value …]
npm run rocket -- act pane.focus pane=0
npm run rocket -- shot   # PNG of the whole window (chat and browser); prints the paths
npm run rocket -- chat list
npm run rocket -- chat new [--cwd path]
npm run rocket -- send --chat id --provider codex [--model id] [--orchestrate] -- message…
```

Peer-chat injection and chat export are not shipped; see `docs/peer-chats-plan.md`.

A shared window bar holds the window controls (`WindowControls.tsx`). The Browser, Files and
Tools switch is three icons that lead the side panel's tab line, or wait beside the window
controls while the panel is closed (`PlaceSwitch.tsx`). Chat tabs remain at the composer. Subscription usage is
centered in the bottom margin (`UsageLine.tsx`; see Window controls and usage below), and the
12-hour clock, no AM or PM, sits centered in the top window bar (`Clock.tsx`, `clock.ts`).

Each provider runs through its own CLI, signed in with your own account. Install and sign in to
the ones you want: `claude`, `codex`, `cursor-agent`, `agy`.

### Window placement

The window opens maximized on the largest display by usable area (`createWindow` in
`src/main/index.ts`), so with a monitor attached to a laptop it lands on the monitor. A native
Wayland client cannot choose its position (GNOME places new windows by the pointer), so on a
Wayland session `npm run dev`, `preview` and `open` start Electron with `--ozone-platform=x11`
and it runs through XWayland, where the position is honoured (`scripts/electron-env.mjs`).
`ROCKET_WAYLAND=1` keeps it a native Wayland client; it still opens maximized, on whichever
display the compositor picks. UI checks keep their fixed 1360x860 window.

### Linux sandbox

Chromium's sandbox needs its helper owned by root with mode `4755`, and Electron updates can
reset that. `npm run dev`, `preview` and `open` check it and repair it with `sudo -n` when
passwordless sudo is available. Otherwise the launcher prints the manual commands:

```sh
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

`ROCKET_NO_SANDBOX=1 npm run dev` starts without the sandbox. Use it only for a quick look: the
embedded browser then renders pages unsandboxed.

## How it fits together

```
renderer (React)  ⇄ MessagePort ⇄  agent host (utility process)  ⇄  provider CLIs
        │                               └─ SQLite transcript
        └─ ipc ─ main (window, browser tabs)
```

- **Main** (`src/main`) owns the window and the browser views, forks the agent host, and hands the
  renderer a MessagePort to it. Chat traffic never passes through main.
- **Agent host** (`src/host`) owns the transcript (`store.ts`), decides what each provider is told
  (`hub.ts`, `hub-utils.ts`, `handoff.ts`), and runs one adapter per provider (`providers/`).
- **Renderer** (`src/renderer`) keeps client state in `store.ts`, with preference persistence in
  `store-preferences.ts` and pane selectors in `store-selectors.ts`. Transcript item rows and
  activity live in `components/TranscriptItems.tsx`; a token stream re-renders one row. The host
  batches events to one message per frame.

### Phone remote control

Open an existing chat, then click the phone button at the top left of the chat, in its header
(`ChatHeader.tsx`). While this chat is connected it grows into a pill with a dot and what remote
control is doing (**Remote control · waiting for a text**, working, or messages waiting), with a
red dot and "needs attention" when it needs review; clicking it opens the same setup dialog.
Enter your phone number with its country
code and the URL of the Google Voice account signed in inside Rocket. Remote control attaches
to that chat: its history, title, folder, provider, model and orchestration setting remain intact.
Changing its model/provider in the composer also updates remote intake. One chat is connected
at a time. Turn it off before connecting a different chat.

Rocket checks for new direct texts from that number every four seconds without running a model
while idle. It passes each text as an ordinary user message, queuing while the chat is busy.
Pictures texted from the phone are downloaded through the signed-in Voice tab (full size) and
attached to that message exactly like images pasted into the composer, so the model sees them. A
picture that fails to download becomes a bracketed note in the message instead; the bridge keeps
running. The
model receives only: “Remote control is on. Messages may arrive from the user’s phone. Rocket
automatically forwards your final replies to that phone conversation, with any local PNG, JPEG,
GIF or BMP image your reply links to.” When off, a short off
notice supersedes the earlier notice. There are no special phone response instructions.

The host forwards final answers from turns started while connected, including turns requested
on the desktop. Progress, reasoning, tool output, failed/interrupted turns and historical answers
are excluded. Long answers are split into ordered chunks without dropping characters. Sending
uses the Voice web composer in the matching thread (opening a background tab if needed), refuses
to overwrite an existing draft, locates the message box by its “Type a message” placeholder,
and verifies a new outgoing message ID in Voice (waiting up to a minute; Voice can take 15–20 s to
list a sent message) before marking a chunk sent. Google accepting a message does not prove delivery to the handset.

A final answer that links a local image (`![Rocket](/path/shot.png)`, `file://…`, or a path
relative to the chat's folder) sends it after the text as its own picture message: the host puts
the file in the composer's image input, waits for Voice's “Send message with an attachment”, and
confirms a new outgoing message carrying media. The link is removed from the SMS text (a plain
link keeps its label). Voice accepts only JPEG, PNG, GIF and BMP; links to other files, missing
files and web URLs stay in the text as written. `npm run rocket -- shot` gives a model a picture
of the window to link.

`phone.json` stores incoming IDs, pending texts, watched turns and outgoing replies privately,
using atomic replacement. Replies are sent before another queued request starts. An uncertain
send or crash during a turn/send pauses the bridge for review instead of silently replaying work
or an SMS. Turning off discards unsent replies and stops future dispatch; an already-clicked Send
cannot be undone. An active model turn continues until stopped in the chat. Pending incoming
texts survive reconnecting the same chat/number/account; changing the destination drops them.
Old messages are baselined when enabled. Deleting the connected chat disables remote control.
The earlier dedicated Phone configuration migrates with its phone number and account preserved.
It stays off and drops its old pending work; open the intended chat and turn remote control on.

Keep Rocket open, the laptop awake and online, and Voice signed in. The reader uses Google's page
client with credentials kept in the browser. Its undocumented recent-message window is bounded;
a gap, missing tab, expired login or unfamiliar response produces an actionable error. Other
incoming media (video, contact cards), outgoing non-image files and remote Stop commands are not
supported; unreadable media is named in the message rather than passed off as seen. Google Voice's
acceptable-use policy prohibits automated sending; this integration is not an officially
supported Google Voice API. Sender-number matching is a convenience gate, not cryptographic
authentication.

```sh
npm run rocket -- phone status
npm run rocket -- phone on --chat <existing-chat-id> --phone +15551234567 --provider codex
npm run rocket -- phone off
```

The UI uses the current chat's selected model. CLI `--model` accepts a live model ID and defaults
to the provider default if omitted. `--voice-url` defaults to `https://voice.google.com/u/0/messages`.
Shell map actions `phone.setup`, `phone.enable`, `phone.disable` and `phone.close` mirror the UI.
Tests cover the real host/renderer and a controlled Voice composer in a marked isolated profile,
without real provider turns or SMS sends.

### Continuous orchestration

Ask a chat to run a continuous task with the `orchestrator` tool. That chat assigns fresh workers,
reviews their evidence and chooses deeper follow-ups, using provider default models. The host
keeps review turns going while `docs/orchestrator/<run-id>/progress.md` records progress,
findings, worker reports and next questions. Message the chat or edit the file's User notes
section to steer it. Stop is available while workers run; asking to wrap up drains current work
and writes a final review. Interrupted runs pause until explicitly resumed after a restart. See
[the orchestration guide](docs/orchestrator.md).

### Orchestrate mode

The composer's Orchestrate mode (Solo or Orchestrate under Mode in the chat header’s + menu, an
indigo Orchestrate chip in the toolbar while it is on, and
`composer.orchestrate` in the app map) makes the picked model the orchestrator of each message in that chat. It stays as set per
chat. Such a message is an ordinary turn, with an `<orchestrate>` block ahead of it
(`src/host/delegate.ts`). The block lists the preferred workers found in the live model lists, with
each provider's usage reading, and the rules for delegating. The preferred workers are Cursor's
Composer, Antigravity's Gemini Flash (medium, or high when needed, never low or Lite) and Claude's
Haiku (`src/shared/orchestrate.ts`). Each is a model family: the newest version in the live list is
used and older ones are not offered, so a new Composer, Flash or Haiku needs no code change.

The model works through the `delegate` tool:
- `start` runs each assignment as a turn in a hidden worker chat. Its `parentId` keeps it out of
  the history, and it is deleted with its parent.
- `collect` waits up to 25 seconds and returns the workers' final messages.
- `review` records whether each worker's report was kept, redone or unused (shown on the card and
  logged to the journal when the turn ends).
- `stop` ends one worker or all of them.

The tool allows one worker per provider at a time. It refuses Antigravity while another
Antigravity chat runs (shared tool identity), refuses a provider at its usage limit, and refuses a
non-preferred model given without a reason. Workers show in the turn as cards whose Open shows the
worker's chat in a pane beside. The turn ends with the orchestrator's answer, and any worker still
running is stopped. Unlike continuous orchestration there are no later rounds. Implementation:
`src/host/delegate.ts` and `src/host/tools/delegate.ts`.

### The running turn

A response opens with one line and no card (`TurnHead` in `Transcript.tsx`). The chat has no provider colour:
the provider's glyph shows in white, inside a turning grey ring while the turn works. The current
step reads as a bold white lead word with lighter words after it ("**Reading** store.ts"),
then the clock and the trail, one tick per step (short for a look, taller for a command, tallest
for an edit, red for a failure). Finished, the same line says how it went ("**Worked** 1m 4s ·
4 files read · 2 commands") and is the turn's only summary. It opens every step, each with its
verb in white and its call in grey. Screenshots the model takes while the turn runs rise in as
small frames below the running transcript, centered in the chat pane. The latest three remain visible for the
whole running turn in a three-wide carousel. On completion, the previews retract upward into
an image icon with a count and dropdown chevron; clicking it reopens the captures. Square previews shrink with the chat pane and
cap at 150px; clickable dots below the previews (one per image) and left/right keys browse captures, and clicking a preview opens the full
image in an app-wide modal. New captures follow automatically until you browse back. The status label
updates in place without fading or blurring between steps. A screenshot is an
image file a step read, or each image path a call printed with its folder (`shared/screenshots.ts`;
URL tails and bare names in code are not files). A file shows once per turn, so a shot and the read
of it share a frame. The host sends each by item id and index (`item.image`), so the window never
names a file itself. Clicking a frame opens
the picture in a modal above the app and browser. The jump button only goes down, to the latest, above the composer.
While a turn runs, its text and tools use the available height above a compact screenshot shelf.
Square previews crop to fill frames up to 150×150 pixels and shrink to fit narrow panes; opening
a screenshot shows the entire image.
An empty shelf takes no space. Auto-scroll follows the latest activity and pauses when the
reader scrolls up. The latest user message pins directly under the transcript's normal top
padding. The turn keeps at least a viewport of height after completion, so a short reply cannot
pull the prompt downward. The full reply can grow beyond that height and scroll with the chat.
The Scroll to latest button jumps to the bottom of the reply, even when its turn fills the view.
During work, the latest progress text appears above one tool line that rolls upward into the
next in a fixed-height slot. Reduced motion replaces the line without animation. The existing
header opens the complete ordered history of tools and progress text in a bounded scroll area.
Screenshot paths travel with history pages even when tool output is omitted, keeping the
carousel available after reopening a chat. Missing images show a retry tile instead of vanishing.

### Interactive transcript

When a turn includes **presentation** items in the transcript (task snapshot or interactive answer),
Rocket renders them in the chat. There is no MCP `present` tool; providers that emit
presentation-shaped content through their own paths show here.
Task snapshots replace in place: a headline, up to six real phases, evidence-backed metrics and
expandable findings. The turn's actual status determines Running, Turn finished, Failed or Stopped;
finishing a turn does not silently mark unfinished phases complete. Without a snapshot, existing
tool activity remains available.

Answers support headline/summary text, clickable route, timeline and image-layer sections, a complete text view,
and follow-up suggestions that send immediately on click while preserving unrelated composer text and attachments.
Image sections use an existing local image (`image.path`, `image.alt`) and measured percentage regions
(`x`, `y`, `width`, `height`) on each entry. Selecting a layer animates the same image to its region;
The camera animates image dimensions and position so it repaints at the displayed resolution throughout
the movement, avoiding a scaled compositor bitmap sharpening only at the end. Whole window or Escape
resets it. Reduced motion removes the animation. The original image joins
the library and must remain available on disk; missing files show an explanation while details remain readable.
Rocket validates declarative content and renders its own components; no model-supplied JavaScript
runs. Views persist in SQLite, appear in chat previews and survive provider handoff as full text.
The same rendering and tool contract apply to Claude, Codex, Cursor and Antigravity. Providers
receive guidance on new and resumed turns, but still choose whether a visual answer helps.

### Switching providers

The SQLite log is the conversation. A provider's own session is a cache of the part it has seen:
per chat and provider the store keeps the session id and the last turn that session contains. A
message resumes the session and hands over only the turns after that mark, naming the files those
turns read and edited. Codex receives them as real history (`thread/inject_items`); the other
three receive a tagged block in front of the message. A provider that lost its session gets a new
one and the whole conversation.

A handoff stays in the receiving session's history, so it carries what each turn concluded, not
how it got there (`handoff.ts`): the user's words, the reply after the turn's last tool call, the
files touched, and each generated picture (Rocket's copy path and prompt, not pixels). The newest
three turns go whole with a line per other tool call; older ones keep their files and the head and
tail of request and reply. The block is capped at 30,000 characters: the middle of the longest
older replies is cut first, then the oldest turns are left out with a line saying how many and,
when the chat id is known, pointing at `chat_history` to read the rest. Missed turns and their
items are read in one query (`turnsWithItems`).

A provider that reports `completed` without a user-facing reply is not accepted as a silent
success. The hub gives that warm session one continuation request with the available tools. If it
still produces no reply, the turn fails with a visible next-step message instead of leaving the
user with an empty response.

Claude's and Codex's provider pickers have a **Subscription / API key** switch above the provider
tabs. The switch is the billing choice, and the composer's provider button shows the mode in use.
Saving an API key does not change the choice by itself: choosing **API key** with no saved key
asks for one first and then switches, and switching back to **Subscription** keeps the key saved.
Rocket keeps each key in the profile (`claude-api-key`, `openai-api-key`) with owner-only
permissions and gives it to a provider only while API key mode is chosen. Claude Code receives it
as `ANTHROPIC_API_KEY`, so it uses API billing instead of its subscription sign-in. Codex
authenticates in a separate Rocket-owned `CODEX_HOME`, which keeps the API credential and its
sessions apart from the user's regular Codex sign-in and config. The settings dialog receives
the saved key only when the user chooses to reveal it. The key stays out of the transcript.
Switching either way clears that provider's cached sessions, so the next
turn starts under the selected billing. The model picker immediately reloads the provider's
live catalog for the selected mode. A switch is refused while that provider has a turn running.
Removing the key while API key mode is chosen returns the provider to its subscription.
The choice is stored in the profile's `provider-access.json`. Subscription usage readings are
unavailable while API key mode is active; check the Anthropic Console or OpenAI Platform for API
usage and billing.
Claude Code enables prompt caching by default, in subscription and API-key sessions alike. Rocket
removes inherited `DISABLE_PROMPT_CACHING*` flags and `FORCE_PROMPT_CACHING_5M` from the environment it
gives Claude Code in both modes, so a launch-shell setting cannot turn caching off or pin it to five
minutes. API-key sessions request a one-hour cache TTL for the main conversation
(`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`, with `ENABLE_PROMPT_CACHING_1H=1` as the fallback; the TTL
override requires Claude Code 2.1.242 or later). The one-hour TTL can preserve a matching prompt
prefix across pauses of up to an hour, but a cache read still depends on the prefix remaining
identical; changing models or loaded tools can require a fresh cache write. One-hour cache writes cost
more per token. The TTL env var outranks a `promptCacheTtl` in the user's settings.json, while
`FORCE_PROMPT_CACHING_5M` overrides the TTL env var and is removed by Rocket. Subscription sessions
within included usage get the one-hour TTL automatically from Claude Code on the main conversation.

What a session is told once (git rules, workspace map) goes to it at start, not again on resume
after a restart. Browser research guidance lives in `browser_read`'s description, so it is not
repeated ahead of messages.

### Tokens

Each turn keeps what it cost (`Turn.tokens`): input tokens across its model calls with how many
were cached, output tokens, and `context` (the input of its last call, i.e. how full the session
is). Claude reports them in `result` and `message_start`, Codex in `thread/tokenUsage/updated`,
Antigravity in `usage` on `step_update` and `result` (input, cache reads, output plus thinking; agy
1.4.2, read from its binary and not yet seen in a live turn). Cursor sends no usage over ACP, so its
turns carry none. Readings go into the journal with each turn's timing; `rocket_diagnostics` summarizes them
per provider and model.

### Composer

The chat tabs stand on the composer's top edge (`Tabs.tsx`); a chat that is answering shows a
grey turning loader on its tab. The box (`Composer.tsx`) holds the message in a composer up to 780px wide, starting 96px tall at any typing
zoom (59px in stacked panes). It carries more light than the cards around it so it reads
first: an edge lit at the top that falls away down the sides,
an even wash down the fill, a faint lit line inside each side and a whisper of grain; nothing is a
spot and nothing moves, and the launch colours on the edge are lit the same way. Send is a round button centred on the message's right side: a faint
disc until there is something to send, white when there is, and a red-tinted Stop (Esc) with a
stationary stop glyph while a turn runs. There is no separate Add to turn or Queue button;
Enter sends a message mid-turn. The footer has no “adds to this turn” status text; whether the
message joins or queues still depends on the provider (see the mid-turn message behavior below).
The centered composer footer shows the active provider icon and model, a hairline, and an inline
monochrome effort rail, with no dropdown chevrons. The model button
opens a menu above the trigger with the live model list (and a filter input when a provider lists
more than 10 models), level ranges (`Low–Ultra`), and the clickable provider tabs in a sunken
switch at the bottom right over the trigger. Ctrl+1–4 switches providers from the composer or inside
the open menu. The effort rail has one notch per level the model offers: Rocket's automatic setting
uses the strongest level in the live catalog and shows a hollow thumb; the provider's reported
default is marked separately. Picking a level makes the thumb solid. Hovering, dragging, or adjusting
with the keyboard opens a level tooltip above the rail with the level name, a `Default` tag when
at default, the provider's description when given, a segmented step bar, and a double-click reset
hint. Double-clicking the rail or pressing Backspace/Delete restores the default.
The + menu lives at the chat header’s right and opens downward: attach files, capture, Solo or
Orchestrate, chat history, and add a chat beside this one. The Orchestrate chip stays in the footer.
The choice is kept per chat and provider like the model (`effortChoice` in
`store.ts`), sent as `chat.send`'s `effort` only when explicitly picked; an absent choice is resolved
by the adapter to the strongest live level when the provider supports effort. It is set by the app
map's `composer.effort`. A model that reports fewer than two levels shows the model name alone,
with no effort rail. Antigravity's per-level CLI entries (`Gemini 4 Argon (Low/Medium/High)`) fold
into one model with `Low–High` on the rail, and the adapter resolves `(model, effort)` back to the
CLI's model ID when running a turn. Claude applies effort to the running session
(`applyFlagSettings`); Codex keeps a turn's effort for the thread, so the adapter sends one on
every turn. The footer omits the running status and clock, and nothing in it moves
as turns start and stop. Nothing glows or runs the box's edge while a chat works; the edge turns
indigo while the chat needs the user.

Above the transcript, each pane has a slim header (`ChatHeader.tsx`): remote control's phone button and the working folder, written with where it is (`~/Desktop/`
dimmer before `rocketv1`; click to change it). It is as tall as the side panel's tab strip, so its
hairline runs on one line with the browser's, and it is there on a new chat too.

### Chat panes

The chat card holds one to four chats. **Add a chat beside this one** in the chat header’s + menu
(the `+` among the tabs is a new tab in the same pane) splits the card: two side
by side, three as two above one, four as quadrants. A new pane opens on the new-chat screen and
takes the focus. Each pane is a whole chat with its own tabs, transcript, composer, folder and
model, and a turn streams into every pane that shows its chat.

Chat cards can sit on either side of Browser, Library, Tools, or a preview. One shared
column allocator (`column-layout.ts`, applied with whole-pixel rounding in `App.tsx`) fits their
widths to the window, gives cards with multiple chats more room, and constrains saved widths on
restore without overwriting the preferences.
If the window cannot fit the usual minimums, columns shrink proportionally to stay on screen.
Dragging either divider transfers space between its neighbors; the opposite column stays put.
Both dividers support arrow keys (Shift for larger steps), and double-click, Home, or Enter
balances all visible columns. Every chat pane comes out the same width: the chat cards share
what the side panel leaves (its saved `browserWidth` or its default share) by how many panes
stand side by side in each, so a wide browser never leaves one chat card larger than the other.
Opening a chat card on the far side of the panel, or closing the side panel while one is open,
clears the saved east width so the cards split evenly again; `browserWidth` stays saved for the
next time the panel opens. A saved east width otherwise pins the east card where it was dragged. Closing the final
left chat moves a remaining chat to the left.

The focused pane is the one last clicked or typed in: Ctrl+1–4 picks its provider. Closing a pane's last tab closes the
pane (the only pane shows the new-chat screen instead). Panes and tabs come back after a restart.

In the renderer (`store.ts`), `panes` says what each pane shows and `views`, keyed by chat, holds
what a shown chat has loaded, so two panes on one chat share a copy. Components read their chat
through `PaneContext` (`pane.ts`); every store action meaning "in this chat" takes its pane.

### Chat history palette

**Chat history** in the chat header’s + menu opens a palette (`History.tsx`, `history.css`) in the window-wide `modal` overlay, so it is the same
size however many panes are open and covers the browser too. Search finds chat titles, folders,
providers and matching transcript passages; provider and folder filters narrow the results.
Matching chats show their newest matching excerpt, with up to 50 chats returned, and the selected passage appears in the preview. The
highlighted chat also shows its folder, last model, turn count and dates (`chat.summary`, read from
the transcript as the highlight settles). Transcript search uses saved host data and is debounced
while typing.
A pick opens in the pane the palette came from, outlined behind it; with several panes a chip
names another pane or a new one, Ctrl+Enter opens beside, and a chat already on screen is focused
where it is rather than shown twice. F2 renames (`chat.rename`). Delete takes the chat away at
once with an Undo for `CHAT_UNDO_MS`: the host stops its turn and holds the transcript
(`src/host/trash.ts`) until a little after the window's Undo ends, or until shutdown, then
deletes it; a crash in between leaves the chat in place. Escape leaves a rename, menu, preview or
search before it closes the palette. If the palette is ever narrower than 700px the preview folds
behind the list (→ shows it, ← goes back); it is centred in the window, up to 1240 by 820 with a 48px margin, so at the 880px minimum window it is 784px and shows both.
The open palette and its target pane are in the store (`history`), as is the chat awaiting Undo
(`deleted`).

### Window controls and usage

The shared window bar (`WindowBar` in `WindowControls.tsx`) sits above every column, with the
window controls always at its right end. The Browser, Files and Tools switch (`PlaceSwitch.tsx`) is three icons in a faint
bordered track, then a hairline. While the side panel is open it leads the panel's own tab line,
level with the tabs' labels and in the same spot for all three places; with the panel closed there
is no tab line, so it stands in the window bar before the controls. The shown place's key is
raised in that track to mark the selected place, and
pressing it again closes the panel. Files keeps the internal `library` action and preference
key. Chat tabs stay on the composer's top edge.

The clock is centered in the window bar with `pointer-events: none`, so it never blocks the drag. The window bar and empty panel chrome use native drag regions (`-webkit-app-region: drag`),
with interactive controls marked `no-drag`. This lets the compositor move the window on X11 and Wayland.
The close control turns red on hover.

Subscription usage (`UsageLine.tsx`, `usage-line.ts`) is a
status line centered in the window's bottom margin under the cards, independent of the chat
columns. It shows provider names and one square bar per provider, without a visible heading or
percentages, for the limit that binds it (`src/shared/usage.ts`): the fullest
account-wide limit, or, where limits are per model group (`scope` on a window: Claude's Opus and
Sonnet, Cursor's Auto and API pools, Antigravity's Gemini and Claude & GPT), the group with the most
room, so a full group does not mark a provider as at its limit while another group can serve it;
fill's fallback provider uses the same rule. The bar is light grey on a dim
track, sand from 80% with the reset day, clay at the limit with "Limit reached" and the reset time.
There are no numbers in the line; each provider's accessible name carries the sentence. The
provider picked in the focused pane has a white name; a provider with no reading shows an empty
track, one the CLI cannot read shows "Unavailable", and a reading older than ten minutes turns
the bar grey. The line re-reads every provider every five minutes while the window is visible (the
host reuses a reading younger than a minute), and narrow windows shorten the bars and drop the
reset notes, then show only the provider nearest its limit with a count of the rest. Hovering or
focusing a provider opens its card upward in a native overlay that may lie over the page, laid out
as Claude Code's `/usage`: each limit's name, a full bar with "N% used" at its end, the reset time,
and refresh; clicking a provider re-reads it. Chat history is in each pane’s chat header + menu (see Chat history above). Every menu and
popover that can overlap the browser uses a native sibling view. Image previews, capture
dialogs, usage flyouts, attachment menus, model selection, chat history, and notices share
`src/main/overlays.ts` and `NativeOverlay.tsx`. The shell renders its existing React tree into
trusted same-origin child documents that main adopts as WebContentsViews; only placement,
readiness, and dismissal cross the overlay IPC bridge. The active browser's bounds and
visibility never change because an overlay opens or closes. Most menus occupy bounded rectangles. The model picker uses a scrollable model list (with a filter when needed) and a sunken provider switch at the bottom within a stable transparent
full-window native surface, so browsing models never resizes the native view.
Tab cycles through its controls, arrow keys switch provider tabs, and Escape or clicking outside
dismisses it. The inline effort rail in the composer footer supports pointer drag, notch clicks, keyboard adjustment, double-click/Backspace reset, and a non-focus-stealing flyout tooltip above the thumb. Selection stays
scoped to the originating chat pane. Modal dialogs have a transparent full-window surface and an intentional dim backdrop.
Suggestions and fill chips share the native stacking controller. Implementation:
`src/main/overlays.ts` and `src/renderer/src/components/NativeOverlay.tsx`.

### The side panel

The side column is one component, `SidePanel.tsx`. It docks below the shared window bar,
with its own tab strip and page area. Every place (Browser, Files, Tools and a file preview) sits
in a card with the chat card's outer spacing and 12px rounded corners, edged in the composer's lit
edge (brightest at the top); the light browser theme keeps its own edge. The window bar above every column
supports native window dragging and double-click maximize/restore. Top to bottom: the **tab
strip** (40px); for Browser only, the **toolbar row** (38px: back,
forward and reload, the address field taking the rest, then the browser's own keys, today the
hands-free reading key); and the place's bar row and stage, flush to the frame. Files and Tools keep a strip in the chat card's
surface, lit from above with a faint grain, on a baseline in the composer's edge colour. The dark
browser's head takes the composer's two tones: the selected tab
and the toolbar row are the composer's lit surface, so the tab runs into the toolbar as the
composer's tab runs into its box; the strip the other tabs stand on is the recessed tone of the
composer's toolbar; and the card has the composer's lit edge, which also outlines the tab, its feet
curving out into the baseline. The address field is a raised pill a step lighter than the toolbar,
showing the site's name at its left. The light browser theme keeps its own surfaces.

The **Browser**, **Files** and **Tools** switch leads the tab strip, before a hairline and the
shown place's tabs (`PlaceSwitch.tsx`, see Window controls and usage). The place
that is shown reaches the spots the shell owns, the tab strip and the toolbar row, through portals
(`StripSlot`, `PlaceTab`, `AddressSlot`), so each place keeps its own state. Browser's page is a
native view laid over `.browser-stage`, rounded to 11px inside the card border
(`setBorderRadius(11)` in `browser-pane.ts`), and main is told
its bounds as for any resize. Files and Tools each show as one tab with their own name and keep
their controls in the bar row (the count, search and view switch; the reset, copy and refresh
buttons).

Browser documents use dark charcoal scrollbars with rounded thumbs and brighter hover/drag
states, including image tabs. Main reapplies the scrollbar stylesheet on each document load;
page colours stay unchanged and forced-colour accessibility mode keeps native scrollbars.

Clicking the place already shown **closes the panel**: it stays mounted but takes no room, the chat
takes the width. Window controls remain in the shared window bar. In the store this is just all of
`browserOpen`, `libraryOpen` and `toolsOpen` being false (`sideShown` in `store.ts`). An **artifact**
(a file preview or a turn's changes) takes the content area with no place marked as shown and its
own tab ("Preview" or "Changes"); a place click then opens that place instead. The app map is
unchanged: `go('browser' | 'library' | 'tools')` and `go('chat')` (which closes the panel) are the
same dispatch the places use (`data-nav` / `data-section` on them).

### Images and files in chat

Paste a screenshot, choose **Attach files**, or drop files anywhere in a chat pane. A thumbnail
tray keeps images beside the draft: click to enlarge, cross to remove, or drag into another chat
to copy. Images may be sent without text; attaching never sends automatically. Accepted: PNG,
JPEG, WebP and GIF, up to 5 MB each, 8000 px per side, 32 megapixels, and ten images totalling
20 MB per message.

Rocket copies image bytes and thumbnails into the profile's `attachments/` directory and keeps
metadata in SQLite. Draft references survive restarts in renderer preferences; sent and queued
ones live in SQLite. Originals may be moved after import. Unreferenced images older than a day are
collected when the renderer reconnects, keeping any still in drafts, queues or transcripts.

Image messages wait for the active turn to finish, even with providers that support text steering;
**Edit** and **Stop** restore the whole message. Claude receives image content blocks, Codex local
image paths, and Cursor ACP image blocks only when its handshake advertises support. Antigravity
receives staged image paths in an `<attached-images>` block and is told to read them with its
`view_file` tool (no inline pixels on stdin). Provider image formats have unit coverage, but real
Antigravity image turns have not yet been exercised end-to-end. On a provider switch or lost session the handoff sends current and recent
images within the message budget and stored paths for older ones, so files must stay available to
the local provider processes.

**PDFs and text or code files** use the same **Attach files…**, paste and drop, shown as cards with name,
type and size (`docs/mockups/file-attachments.html`). Clicking one opens it in the side panel:
text as text, a PDF as its first 12 pages as images. The host decides what a file is from its
bytes: `%PDF-` is a PDF, UTF-8 without NUL bytes is text, anything else is refused with a message.
Limits: 25 MB a file, 50 MB and ten attachments of any kind per message. PDFs are read with
poppler-utils (`pdfinfo`, `pdftotext`, `pdftoppm`) outside the app; a password-protected or damaged
PDF is refused at import, and nothing in a file is rendered as a page or executed. The stored copy
keeps its extension, with extracted text beside it (`<id>.extracted.txt`) and preview pages in
`<id>.pages/`.

Every provider gets files the same way (`src/host/providers/images.ts`): the message names each
file's stored path and the text follows in `<file>` blocks, up to 60,000 characters a file and
120,000 a message, current files first. Past the budget, or for a PDF with no text, the model is
told to read the stored file. Because files travel as text, Antigravity takes them.

Every attachment has a ⋯ menu (also right-click, Shift+F10 or the context-menu key;
`AttachmentMenu.tsx`, `docs/mockups/attachment-reuse.html`):

- **Copy image** and **Search image on Google** appear on image attachments (`attachment-image.ts`,
  `src/main/google-image-upload.ts`, `src/shared/google-image-search.ts`). Copying writes the PNG/JPEG
  bytes to the system clipboard; searching uploads the stored file from `attachments/` to Google
  Search and opens the resulting page in a browser tab. Right-clicking inside the shell or a browser
  tab (`src/main/edit-context-menu.ts`) shares the same context menu for selection cut/copy/paste,
  link copying, image copying, Google Lens / Google image search, and element inspection.
- **Copy to chat** lists New chat, chats open in panes, then recent chats with a search, and
  appends the attachment to that chat's draft. Nothing is sent; a notice offers Undo. Dragging an
  attachment onto another pane does the same. A copy is the same stored file referenced twice, so
  deleting the source chat leaves it working.
- **Save as** opens the system save dialog in main; the host copies the stored original there.
- **Reveal stored file** shows the host's copy (`<id>.<ext>`); main refuses paths outside the
  profile's `attachments/` folder.

The chat header’s + menu (`AddMenu.tsx`) also captures into that composer's draft (`Capture.tsx`,
`docs/mockups/screen-capture.html`): **Browser page**, **Rocket window**, **Another app's window…**, **Entire
screen** (under the pointer) or **Select a region…**. Main does the capturing
(`src/main/capture.ts`) through Electron's `desktopCapturer`, which on X11 lists every window and
screen (Rocket finds itself by `getMediaSourceId()`, so its capture includes the native browser
view). Under PipeWire (Wayland) it returns only the one source picked in the system dialog. A
region capture hides Rocket, freezes the screen into a frameless sandboxed window and crops source
pixels from the drag. Every capture opens a review dialog with a pen (red, yellow, blue, white),
an eraser that removes paint only, and Clear; drawing is flattened into the image at capture
resolution. Add to draft imports it like any image (JPEG if a busy screen exceeds 5 MB) with an
Undo notice; Retake and Cancel change nothing. The destination is fixed when a capture
starts.

#### Generated images

Codex makes pictures with its built-in image generation, asked for in plain words or with
`$imagegen` (on by default in codex-cli 0.161.0; image turns use limits faster than text). Its
`imageGeneration` thread item becomes an `image` item in the transcript at the point in the reply
where it was made: `generating`, then `done` or `failed` with a sentence saying why (such as a
used-up limit and when it resets). Codex sends both the saved file (`savedPath`, under
`~/.codex/generated_images/`) and base64 PNG (`result`); the hub keeps Rocket's own copy in the
attachments folder, with an ImageMagick thumbnail when installed, so the picture survives Codex
cleaning its folder. The item then carries the stored `ImageAttachment` and none of the provider's
bytes. A turn that made pictures ends after they are saved, and one still `generating` at turn end
is marked failed. Codex's `imageView` item is a small step, "Viewed <file name>".
`ROCKET_CODEX_TRACE=<file>` appends every app-server notification, long strings cut; the header of
`codex.ts` records what one live image turn sent.

**For every provider**, `generate_image` (`src/host/tools/image.ts`, `src/host/image.ts`) lends
Codex's generation to Claude, Cursor and Antigravity. Arguments: `prompt`, optional `aspect`
(square, landscape, portrait) and up to four `reference_images` (absolute paths). `ImageRunner`
runs one hidden Codex turn per call, as a fill does (`fill.ts`): a chat of its own in a folder
under `image-chats/` in the profile, hidden from the chat list, window events and library, deleted
when the turn ends (`recover` clears any a crash left). The calling chat gets its own `image` item
through `hub.addItem`, so it shows the same placeholder and picture, and that item is what puts it
on the library shelf (maker: the calling provider). The picture is also copied to
`generated-images/` in the profile and the tool answers with that path, not pixels: a model reads
the file to look, or open it from the library. Codex's own steps and tokens do not join the
calling chat. Limits: two pictures at once, five minutes a run; a used-up limit, a refusal or
Codex not being signed in come back as readable sentences. The description tells models to use it
only when the user asks for a picture or generative edit, never to crop, zoom or resize. As with
any tool, restart the app and use fresh provider sessions before a session sees it.

The picture appears where it was made (`GeneratedImage` in `Transcript.tsx`, designs in
`docs/mockups/generated-images.html` and `generating-image-variants.html`). It is not folded into
the turn's steps and moves rather than remounts when the final reply arrives. While generating, a
field of dots ripples from the centre with no label or clock (screen readers hear "Generating
image"; reduced motion holds it still). The finished picture comes into focus in place, up to
520 px wide, with the prompt as a two-line caption. Clicking opens the full-size viewer
(`useImagePreview` in `Attachments.tsx`); its ⋯ menu offers Preview, Copy to chat, Save as… and
Reveal stored file. A failure is its sentence in the error colour. `tests/ui/generated-images.spec.ts`
drives it through `UI check: image` in `ui-test.ts`.

### Library

The **Library** place in the chat card's top row opens every file the chats have touched, beside the chat
(`LibraryPanel.tsx`, `docs/mockups/document-library.html`). Only
five sources fill it:

- attachments a chat has sent (drafts are not listed until sent);
- pictures a model generated ("Made by a model", with the provider as origin);
- files a model downloaded with the browser (indexed at turn end from main's download record);
- Markdown files a turn wrote (from the turn's changed files);
- files opened from a chat (a link or `npm run open`).

Attachments and generated pictures are read live from the store; the rest are rows in
`library_files`, keyed by path, so a file keeps the source it first arrived with. Fill and
generate_image hidden chats stay off it (`src/host/index.ts`). On the first start with a library, Markdown files earlier turns wrote are added
once from the stored turn patches, dated by the last turn that wrote them; deleted files are
skipped.

The panel has a filter rail (source, kind, chat, added; each option shows how many files it
would leave), a search over names, folders, paths and chat titles, and a grid or list. Cards show
host-made previews (`src/host/library.ts`): a PDF's first page (`pdftoppm`), a picture thumbnail
(the attachment's own, or ImageMagick's), the start of a text or Markdown file, or an Office
file's embedded thumbnail. Previews are cached under `library-previews/` by path, size and time,
at most two are made at once, and a card asks only as it scrolls near. A missing tool or failed
preview leaves the type mark; a moved file shows as missing. Clicking a card opens it in the side
panel (text, rendered Markdown, a PDF's first 12 pages, or the picture) with **Library** to go
back.

Filters, search and opening go through the app map (`library` place, `library.clear`,
`library.open`, `library.delete`) and the same filters in `src/shared/library.ts`, so the shelf
the user sees is one consistent index (`src/host/library.ts`). There is no MCP library tool.
In-panel PDF and text viewing are built; richer annotation is tracked in
`docs/attachments-roadmap.md`.

### Messages sent while a turn runs

The composer stays open while a turn runs; Esc or Stop stops it. A message to the answering
provider joins its turn (`Hub.post`, `ProviderAdapter.steer`): Claude Code gets a streamed user
message with priority `next`, Codex uses `turn/steer`. It is wrapped in an instruction to carry on
without acknowledging it. The model reads it only at its next step, so until then it shows dashed
under the turn ("Claude reads this at its next step"). The adapter calls `steer`'s `taken`
callback when the model reads it (Claude Code echoes it with `--replay-user-messages` and reports
`command_lifecycle` `started`; Codex reports a `userMessage` item). Only then is it stored as a
user item marked `steer` inside the same turn, at the point it was read, and the transcript
splits the turn there, folding earlier steps into their own summary. Words a turn never read are
recorded when it ends, not sent again; a stopped turn dropped them, so Send now sends them first
and Stop returns them to the composer.

Cursor and Antigravity cannot take words mid-turn, and a message to a different provider must
wait anyway. Those queue in the hub, show under the turn with **Send now** (stop, then send) and
**Edit**, and go out together as one message to the last picked provider when the turn ends. Stop
returns queued text to the composer. Answers to a question card in a plain chat use the same
queue. Stop cancels a Claude message still queued inside Claude Code
(`interrupt({ cancelQueued: true })`); only a CLI too old to cancel has its process retired, which
ends its background work.

### Turns a provider starts by itself

Claude Code can start a turn with no app message: when a background subagent or shell finishes it
answers on its own. A turn whose reply ends while such tasks still run is held open in its
working state, its head reading "Waiting for 2 background tasks" (`Turn.activity`, set through the
sink, never stored), and the follow-up lands in it (Stop ends the wait). A follow-up with no turn
open, after a restart for instance, gets a turn of its own through `onUnprompted` (`provider.ts`)
with a notice saying what finished. While background tasks are live the Claude Code process is
not retired for idleness, since that would kill them.

### Browser

The browser panel has a Safari-style address field on its own row with back, forward and reload
beside it, and below that Chromium's tab strip and shortcuts (Ctrl+T, W, Shift+T, Tab, 1–9, L). Each tab is a native view owned by main (`src/main/browser-pane.ts`);
only the active one is on screen. Background tabs are hidden with `setVisible(false)`; set
`ROCKET_BROWSER_HIDE=park` to move them off screen instead if one ever comes back blank (see
`src/main/browser-url.ts`). Tabs, history and the last session are kept in the profile.

The address dropdown is a view of its own (`browser-suggest.ts`, `src/renderer/suggest.html`)
stacked above the page, so it overlays the page and never moves it; so is the Fill with Rocket
chip. While typing, the field fills in the most visited matching site with the added part
selected, as Chrome does (`completeAddress` in `browser-url.ts`): Enter opens it, Backspace or
Escape takes it back. Pages are made with `focusOnNavigation: false`, since Electron would
otherwise steal keyboard focus from the address field mid-word on each navigation.

While a chat uses browser tools, Rocket opens the Browser side panel and selects the page being
worked on; the tab title and address follow its navigations. A user action in the browser (such as
choosing a tab, typing an address, using browser controls, or focusing the page) takes control for
the rest of that running turn, so later tool calls keep working without switching the visible tab
back. Following resumes on the next turn. Background and quiet browser work stays out of view.

Closing tabs keeps Rocket and its chats open; the last tab leaves one home tab. Agent tab-close
calls remove restored tabs without loading them and wait for native page cleanup before returning.
After session restore, the selected page loads first. Remaining tabs warm in the background one
at a time, with a one-second gap between starts and no new starts while the selected page is
loading or the browser panel is hidden. This spreads startup work out; many open tabs still
consume more memory as they load. Switching to a tab that has warmed reuses its loaded document.
Every provider is told that only an explicit request to quit authorizes closing the app or its
process, including restarts after source edits.

**Browser compatibility.** The session presents a Chrome-style identity: plain user agent, no
`navigator.webdriver`, client hints, a
filled `window.chrome`, and per-tab debugger wiring (`browser-url.ts`, `browser-pane.ts`,
`chrome-object.ts`). This remains an embedded Electron browser, not native Chrome; it does not
guarantee challenge-free browsing. Some edge cases (for example `Critical-CH` restarts) are not emulated yet.

**Manual verification.** Browser reads recognize Cloudflare's `cf-mitigated: challenge` document
header and specific verification titles/headings, including when the page returns HTTP 403.
They return `BROWSER_VERIFICATION_REQUIRED` with the original tab and instructions to show it,
pause actions on the site, and let the user verify. Batch reads keep challenged tabs open;
`web_read` preserves this notice on browser fallback. After the user confirms, the model reads
that same tab without a URL, preserving its document and session. These are model instructions,
not an enforced action lock or automatic turn resumption. Generic errors still fail and no
challenge earns citation credit. Embedded widgets without a recognized heading/header may still
need visual inspection. `tests/ui/browser-verification.spec.ts` tests a local stand-in through
manual input, subsequent tool reads, and an isolated app restart; it does not prove live CAPTCHA acceptance.

**Pages preload, as with Chrome's "Preload pages".** Electron 44 was verified (2026-10-21) to run
speculation-rules prefetch but not prerender (a prerender rule falls back to a prefetch); this is
not yet rechecked on Electron 45.5. So the same debugger session puts
one prefetch rule into every top document, from an isolated world: a same-site link the pointer
rests on for 200 ms, or presses, is fetched before the click. Sign-out links, downloads and
`target=_blank` links are skipped. HTTPS responses' CSP gains `'inline-speculation-rules'` so
strict sites accept the rule, and the address field preconnects to wherever Enter would go
(`src/main/browser-preload.ts`, `browser-suggest.ts`).

**The browser from a shell.** `npm run browser -- <verb>` (`scripts/browser.mjs`) sends any
`BrowserAgentOp` to main over the loopback control channel (`browser.op` in
`src/host/control-channel.ts`, forwarded to `BrowserAgent`): navigation, reads, real input,
screenshots and PDF, the request log, HAR, cookies, routes, downloads, and raw DevTools protocol
(`cdp`, `events`). Images and output over 20,000 characters are saved under
`<profile>/browser-results/` and the path is printed. It is not an MCP tool, so it costs nothing
in a prompt; `agent-situation.ts` points models at `help`. `--tab`, `--chat` (or `ROCKET_CHAT`)
and `--frame` apply to individual verbs. Targets (`e12`, `text=…`, CSS) and `read`'s element list
reach into open shadow roots, where web components keep their controls. `shot --som` draws each
visible control's ref as a red badge on the picture (`browser-som-draw.ts`, straight into the
bitmap; the page is untouched) with any other `shot` flag, and `markers` says how many landed.
`run <plan.json | ->` now submits a structured job
and returns immediately with its ID and manifest path. `status <id>` reports progress;
`cancel <id>` aborts HTTP and prevents queued browser calls (active browser calls finish).
CLI and MCP `browser_jobs` use the same host executor (example plans in `playbooks/`).
Every step saves its full result;
screenshots save binary files, HTTP saves original response bytes and headers plus extracted
HTML text when available. Jobs support dependencies and bounded concurrency. Browser operations
on explicit, distinct tabs run concurrently; calls on the same tab serialize across jobs. Raw CDP,
session-wide calls and calls without an explicit tab remain exclusive within the job executor.
CLI, MCP, and jobs share one tab lock table (`browserTabLocks`), so the same tab is not driven
concurrently from shell and a job; `tabs` stays unlocked. HTTP runs concurrently. Failed dependencies skip their descendants;
independent work continues. `completed` means terminal, so inspect each step's status. Plan shape,
`after`, and `$ref` examples are in [browser-batch-plan.md](docs/browser-batch-plan.md).

Jobs use their own background work tab for implicit navigation and reuse it for subsequent
untargeted steps in the same chat scope. A read without a URL can still use the current page
when the job has no work tab. Pass an explicit tab ID to drive an existing tab.
Jobs close their background work tabs and explicit background opens after completion,
failure or cancellation. Set `cleanupTabs:false` to retain these tabs. The `reads` step
always closes its per-page tabs. Existing tabs are never added to this cleanup set.
Cleanup failures appear in `cleanupErrors`. Old arrays of command strings are rejected before
execution. Jobs persist under `<profile>/browser-results/jobs/<id>/`; status lookup is currently
in memory, while saved artifacts survive restarts. Browser steps with a named or job-owned tab
snapshot the tab's network log around the operation, wait for
network quiet after navigation-heavy ops (defaults: 500 ms quiet, 8 s cap), save filtered response
bodies under `<stepId>/network/`, and list them on the step artifact as `network` (with
`networkFiltered` when static or tracker rows were omitted). Plan field `networkCapture` overrides
quiet timing and `includeStatic`. Durable job recovery and cancellation of active browser calls
remain to be implemented. `browser_read`'s `urls` form does not use the job executor: it reads up
to four pages at a time in its own fan-out, each in a background tab (`FAN_OUT` in
`src/host/tools/browser.ts`).

**Hands-free reading** (browser toolbar or Alt+S; `docs/mockups/reading-scroll.html`) scrolls the
page at a shared speed (`ReadingControl.tsx`, `src/main/reading-scroll.ts`, `src/shared/reading.ts`).
Wheel, keys and clicks pause or adjust it; the artifact panel header offers the same control for
open files (`PanelReader.tsx`, `src/renderer/src/panel-reader.ts`).

**Logged-in sessions.** The embedded browser can share the user's sessions from their OS browser
(`src/main/cookie-import.ts`). On first launch, cookies from the default OS browser are copied
into the persistent `persist:browser` session, once (a `cookies-imported` marker records it).
Later, the page's right-click menu has **Import login cookies**, listing each detected browser
with "This site" and "All sites". Chrome, Chromium, Brave, Edge and Vivaldi are read from their
profile's Cookies database and decrypted with the key in the login keyring ("<Browser> Safe
Storage", via `secret-tool`); Firefox's `cookies.sqlite` is read as-is. Only the user's profile is
read, never written, and the database is copied first so a running browser cannot block it.
Partitioned Chromium cookies are skipped and counted separately: Electron's cookie import API
cannot preserve their top-level site scope. They must be established by visiting the site inside
Rocket; import never deliberately flattens them into unpartitioned cookies. Older cookie databases
without partition metadata remain supported. This does not repair cookies from earlier imports.
Logins survive restarts because the app's quit path (`src/main/index.ts`, `before-quit`) rewrites
the browser's session-only cookies to expire in 30 days and flushes the cookie store before exiting.
A crash or a kill skips that step, so a login made in the last 30 seconds can still be lost then.

**Chat links** open beside the conversation: HTTP(S) URLs and local HTML, images, PDFs and media
open in a browser tab; text and source files open in a closable artifact preview (Markdown
renders as a document, `:line` / `#Lline` highlights a source line); a folder opens as a list of
links. Markdown links, bare URLs and recognizable file paths, including inline-code paths, are
clickable. Relative links use the chat's working folder (or the containing artifact's). Text
previews are limited to 2 MB; missing files and unsupported binaries show an actionable error.
Nothing opened from inside the app is handed to a system app, and links that try to open a new
window take the same path.

### Fill with Rocket

Right-click a text field in the browser: **Fill with Rocket** writes the answer straight into the
page; **Fill with instructions…** asks first; right-clicking in a form with two or more text
fields offers **Fill this form with Rocket**. No chat opens and nothing is kept
(`docs/mockups/fill-with-rocket.html`).

- **Main** (`src/main/page-fill.ts`) asks the page, through an isolated-world script
  (`fill-page.ts`, world 1208), what is under the pointer: the field, its form (the `<form>`, or
  the nearest ancestor with two or more fields), each field's label, value and selector, and the
  nearby text. Passwords and payment fields are never filled; dropdowns, checkboxes and fields in
  embedded frames are left alone.
- **The host** (`src/host/fill.ts`) runs one turn in a hidden chat in `<profile>/fill/<id>`, with
  the model last sent from the composer (kept in `fill/model.json`; the menu names it), and every
  tool a chat turn has. `fillPrompt` (`src/shared/fill.ts`) tells it to read the user's tab but
  never act in it, check facts at their source, write as the user, leave fields needing the user's
  own details, and never submit. Its reply ends with a ```` ```rocket-fill ```` JSON block that
  `parseFillReply` reads. The chat never reaches the window (`FillRunner.observe` swallows its
  events; `chats.list` and the library skip its folder) and is deleted with its folder at turn end
  (a fill cut off by an exit is cleared at next start). Tabs the model opens stay in the
  background (`BrowserAgent.setQuiet`).
- **The chip** (`src/renderer/fill.html`) is a transparent 500 px view over the page, above the
  field's top right corner, following it as it scrolls. Working, it shows the current step
  (`describeStep`), time, Sources (live count and list) and Stop (or Esc). Done, it offers Sources,
  **Another go** (Sound like you, Shorter, More detail, Friendlier, A different take, With
  instructions…) and **Undo**, and goes away when the user types in the field or clicks elsewhere.
  A failure says why and offers Try again, with another provider when one has usage left. The tab
  being filled wears a turning ring.
- **Text goes in as typing would**: `insertText` for text boxes (Ctrl+Z undoes it), a paste for
  rich editors (Lexical, ProseMirror, other contenteditables). Undo restores what the fields held
  before the last fill; in a rich editor that is the text without formatting.
- **Sound like you** rewrites the fill in the user's voice from up to 40 of their own messages
  (`Store.userMessages`, which already skips legacy goal turns, then excluding fill chats and
  pasted blocks and very short or long text in `voiceSamples`). Those messages go to the provider
  doing the rewrite.

### Sources

Search results are leads. Rocket records a page as a source only after a reader returns usable
content. Navigation, a download alone, empty output, search pages and recognized access challenges
do not count, and provider fetches with textual failures are marked failed even when their
protocol omits an error flag. Detection is conservative and heuristic: an "opened" mark means
readable content came back, not that a claim is true. The source record and citation notices are
shared by all four providers (`src/shared/sources.ts`).

### Tools

The app owns its tools and every provider sees the same ones. The host keeps them in one registry
(`src/host/tools/registry.ts`) and serves them over a single loopback MCP server (`channel.ts`),
the one channel all four CLIs accept; each session's URL names its chat. Antigravity is the
exception: its MCP config is global, so the app registers itself there as `rocket` (`agy mcp add`)
and works out the chat from the running turn. Its CLI leaves MCP tools out of the model's prompt
unless a tool is marked `antigravity/alwaysLoad`, which every On tool is; the adapter opens a new
conversation's first message with the deferred ones, their arguments and how to call them.
On register it also drops retired subprocess MCP entries (`rocket_browser`, `rocket_screen` from
older lab scripts) from `~/.gemini/config/mcp_config.json` and runs `agy mcp remove` for each.
The `rocket` server exposes `browser_read`, `browser_save`, and `browser_jobs`. The browser CLI
uses the same host browser operations through the local control channel.

Besides the browser tools there are `browser_jobs`, `web_read`, `chat_history`, `generate_image`,
`orchestrator`, and `delegate`, and with `ROCKET_SELF_CHECK=1` the three self-check
tools (`rocket_check`, `rocket_diagnostics`, `rocket_note`). Each tool is On, Deferred or Off per
provider (see Tool-call history below); an On tool's whole schema is in every session's prompt, so
what a model should simply know goes ahead of the user's message (tabs, file map, notes, the live
where-line, trouble reports); a tool is added only for something a model must do. Research method
lives in `web_read`'s description. Shell navigation is not an MCP tool: the UI and main's `uiMap`
op share `src/renderer/src/app-map.ts`, and every turn's `<agent-environment>` carries the current
where-line from that dispatcher.

**No tool cuts its results.** A tool returns everything it found; the registry
(`src/host/tools/registry.ts`) writes any text part longer than 16,000 characters to
`<profile>/tool-results/<chat>/` and hands the model the head (about 4,000 characters, ended at a
line break), the headings further on with their line numbers, and the file's path to grep or read
with its own file tools or `web_read {path, offset}`. Files older than 30 days are removed at host
start; deleting a chat removes its folder. A silently cut page or transcript is worse than a long
one: the model believes it saw everything and builds on the gap. Views that are deliberately partial
say so and how to get the rest (`browser_read`'s default glance shows the first 6,000 characters of
text and points at `focus: "text"`).

#### Research

`web_read` (`src/host/tools/research.ts`) sits beside the browser tools. Native provider search
remains available; there is no Rocket `web_search` MCP tool. `web_read` fetches source text directly, extracts HTML
with Readability and PDFs with `pdftotext`, falls back to the browser when an HTTP read fails, and
accepts downloaded PDF paths. For YouTube watch URLs (`src/host/tools/youtube-transcript.ts`),
`web_read` pulls captions directly through innertube (cached plain text with title, channel, description
and timestamped transcript), falls back to `yt-dlp` when installed, and only then to the browser;
`browser_read` also attaches captured JSON responses and YouTube caption tracks (`src/main/browser-json-attach.ts`).
It keeps the whole extracted text on disk and returns all of it; a
long text comes back as its head and outline with that file's path (offset/max read a range). It
reports attempts and retrieval time and bounds download size and time. It never passes source content through
a summarizing model. Access challenges stay explicit failures; no bypass is promised.

#### Browser tools

- `browser_read` returns a page as text with links, image URLs, controls with short refs, and the
  data requests it made. Pass `url` to navigate, or `tab` to read an open tab. It is read-only:
  agents do not click, type, screenshot, or download through this tool.
- `browser_save` downloads an image or other file from an image URL or page target into Rocket's
  downloads and Library, preserving the embedded browser's tab and signed-in session. It reports
  the saved path or a concrete download failure.
- `browser_jobs` starts, inspects or cancels background collection jobs (structured HTTP and
  browser steps with dependencies and saved artifacts). The CLI `run`, `status` and `cancel` verbs
  use the same executor; see the Browser section above and `docs/browser-batch-plan.md`.

A model works in tabs of its own, marked with a dot in the tab strip, and touches yours only by
id. Opening one or navigating it switches the browser view to follow along, but the page never
takes keyboard focus from the composer. Open tabs ride at the head of the user's message when
they change, so listing them costs no call. A page counts as loaded when its document is ready.
While a turn uses a tab it runs at full speed even when concealed; afterwards it is an ordinary
background tab, and a deleted chat's own tab is closed.

Rocket's Codex process disables the bundled `unified-computer-use`, `browser` and `chrome`
plugins through process-local overrides, so `cua_repl` and related skills and hooks do not
compete with Rocket's browser tools. They apply to new and resumed chats when that process
starts; restart Rocket after updating. Native web search, other plugins, and Codex sessions
outside Rocket keep their settings.

#### Shell awareness and snapshots

There is no MCP tool to drive or snapshot the Rocket shell. Main still captures the running window
for internal use and UI checks (`src/main/ui-snapshot.ts`): JPEG previews, visible control names,
native view bounds, and on X11 a composed window image when ImageMagick is available. Artifacts land
under `<profile>/ui-snapshots/`. Isolated UI regression uses `npm run check:ui` (Playwright against
a private profile) and `scripts/ui-runner.mjs` for script workers, not model-facing tools.

#### The app map

The shell is finite, so a model navigates it by name rather than hunting for buttons.
`src/shared/app-map.ts` is a hand-written map of every **place** the shell can show (`chat`,
`browser`, `tools`, `library`, with their parameters) and every **action** (`pane.add`,
`chat.open`, `library.open`, `library.delete`, …), each naming the component file that renders it. The renderer's
dispatcher (`src/renderer/src/app-map.ts`) implements it: `where()` reads the shell's state in the
map's words, `go(place, params)` shows a place, and `act(action, params)` does an action, going to
its place first if needed. Toolbar and panel controls call the same `go` and `act`, so a click and
a model take one path. Mapped controls carry `data-nav="<place>"` for accessibility tooling.

Main's `uiMap` op runs the same dispatcher for host-side callers (notably the where-line in
`<agent-environment>` via `src/host/tools/ui-map.ts`). A wrong place, action or parameter is
refused with the valid choices and nothing moves.

Three checks keep the map and the UI one thing: the typecheck fails on a map entry the
dispatcher does not implement; `src/shared/app-map.test.ts` fails on a `go`, `act` or `data-nav`
naming something the map lacks, a map entry no control uses, or a place whose `file` is gone; and
`tests/ui/app-map.spec.ts` fails on a place the running app cannot reach. Adding UI a model may
need is therefore: a map entry, a handler (the typecheck says where), state in the store, and a
control that calls `go` or `act`.

Every turn's `<agent-environment>` block (`src/host/agent-situation.ts`) carries one live "Where
you are" line from the app-map dispatcher. A **fresh** provider session also gets the few operating
rules no tool states (keep Rocket running, tick links the app's reader opened this turn, plans as
files); later turns get only the where-line, because every copy stays in the session's history.
Research method is in
`web_read`'s description; place and action names are documented in `src/shared/app-map.ts` for
developers and tests, not duplicated in every session prompt.

#### Question cards (no MCP tool)

Older turns may still have **question** items in the transcript (option cards the user can answer).
`question.answer` on the host port sends the reply as the chat's next message. There is no
`ask_user` MCP tool; models ask in plain language in the reply. Cursor's blocking ACP questions
(`cursor/ask_question`) are skipped the same way, and plan approvals are auto-accepted for
unattended runs.

#### Chat history

`chat_history` (`src/host/tools/chat-history.ts`) lets models search and read previous chat transcripts. **Search** and **read** are separate calls: pass `query` (optional `all_folders`, `limit`) or pass `chat` (optional `turn`), not both. `limit` applies only with `query`. Search matches user messages, assistant replies, and tool steps, scoped by default to chats in the same folder unless `all_folders=true`. Read returns formatted turns for a chat id; `turn` may be a full turn UUID, a unique UUID prefix, a numeric turn seq (as shown in `### Turn …` headers), or a range `start..end` (empty end means through the latest turn). A long transcript is saved to a file like any long result. Transcript text is marked as untrusted historical data, not instructions.

### Plans

A model's todo list is not shown or stored: the user does not want a planning UI. Adapters consume
their provider's plan updates (Claude Code's `TodoWrite`, Codex's `turn/plan/updated`, Cursor's ACP
`plan` update), and the hub drops them before storage or display (`tests/ui/plan.spec.ts`).
How a model should break down and finish a request is in the `<agent-environment>` block
(`src/host/agent-situation.ts`), not in a tool.

### Browser context freshness

Every provider turn receives a newly queried browser snapshot, including resumed sessions.
It explicitly reports empty or unavailable state, always includes the selected tab even when
other tabs are omitted, and distinguishes selection from panel visibility. Models are told
to inspect the relevant page and use explicit tab IDs; this snapshot does not freeze the browser
or automatically read page contents. The live environment block reports which panel is visible.

### Workspace and folder notes

Rocket keeps one app-owned behavioral summary in `<profile>/behavior.md`, shared across all
chats, folders, providers and models in that profile. `src/host/behavior.ts` seeds it with the
initial agreed summary only when missing. The host rereads the complete file on every turn,
including resumed sessions and worker turns, and supplies it as `<rocket-behavior>` through
the common context path. A revised file takes effect on the next turn without a restart.
Models receive its absolute path and guidance to revise the whole summary when interactions
teach something useful, without requiring remember/forget commands. It has no imposed size
limit, appended log, or UI. File edits use the providers’ existing file tools; models are told
to reread before rewriting because chats share the file (simultaneous edits are not locked).
Read failures are logged and reported in the turn context rather than dropping other context.

A new provider session starts already knowing the folder (`src/host/workspace.ts`): its files, one
line per folder from `git ls-files`, cut to a budget by listing upper folders and counting what
lies deeper; and any notes already stored for that folder. So a session's first calls are not
spent listing and searching. Notes in the store are shown in `<workspace>` when present; there is
no MCP tool to add new folder notes. Self-check mode offers
`rocket_note` for observations about Rocket itself in the journal, not folder notes.

### Several assistants, one folder

Chats can run at once in the same project, and the user and other programs change files too. Ahead
of a message, a model is told (`src/host/teamwork.ts`) who else is working in the folder and on
what, what other chats finished there since its last turn, and which files changed under it, so
it re-reads those before touching them.

Git is the app's job, not the models'. When a turn completes, the files that changed during it are
committed on the current branch, alone, with the user's request as the message (`src/host/git.ts`).
Changes come from comparing folder snapshots at the turn's start and end, so shell-made changes
count; what the user had already changed and files another running turn edited are left out. The
workspace-local `.rocket-profile/` directory is excluded from these snapshots and commits.
A stopped or failed turn commits nothing: its files go in with the turn that finishes the work.
Nothing is pushed, hooks are not run, and no commit is made mid-merge or off a branch. Models are
told not to commit or bring git up. `ROCKET_AUTO_COMMIT=0` turns committing off, and a folder that
is not a git repository is left alone. Claude Code sessions on this repository outside the app are
covered by a Stop hook (`.claude/settings.json`, `scripts/auto-commit.sh`).

The same snapshots show the user what a turn did. A finished turn that changed files carries a
line under its reply, `Changed 3 files +184 −12` with a balance bar, which opens the turn's
unified diff in the artifact panel (`ChangesView.tsx`) with a strip of files to jump between. The
patch is `git diff` between the snapshots of the turn's own files (`patchBetween`), parsed by
`src/shared/patch.ts`, stored with the turn (`turn_patches`, cut at 2 MB on a file boundary) and
served by `turn.changes`. Git's output is read only up to that cut and then stopped, so a turn that
rewrote tens of megabytes still gets its record. It needs no commit, so it works with committing off.
The commit names exactly the turn's files; one whose deletion is already staged is committed by
pathspec without being added again, since `git add` refuses a path it cannot find.

In the transcript, the clickable file summary opens the diff; there is no separate Review
action. Borderless Keep (check) and Undo (curved arrow) icons sit alongside it, with accessible
labels and tooltips. Keep acknowledges the already-applied edits. Undo asks for confirmation
in place. Keep or successful Undo immediately folds the row into a compact, clickable status
line; older undecided changes also collapse when a new turn starts, without being marked kept.
Clicking the status line reopens the summary and available actions; Hide folds them away again.
Kept acknowledgements survive reloads, and Undo remains available.
A failed undo leaves the controls accessible. Reduced-motion mode omits the collapse animation.
Change details can arrive after the turn finishes; the review card keeps the same React hook
order before and after they arrive so that update cannot unmount the app with a renderer error.

The panel's header offers **Undo this turn**: a strip names the files, and on Undo they are put
back from the turn's start snapshot (`restoreFrom`: working tree only, index untouched; files the
turn made are removed). With committing on, the reversal is committed as `Undo: <request>`. The
turn stays in the chat with its diff dimmed and its line tagged `undone`, and the next model in
the folder is told the files changed under it. Undo is not offered while a turn runs in that
folder, when one of the files has changed since (the note names the file), or when the kept patch
was cut, since undo restores only the files the patch names (`teamwork.undoable`).
There is no redo: the diff is still there, and a model can be asked to redo it. States are in
`docs/mockups/turn-changes.html`.

### Transcript, document and browser zoom

Alt + wheel (or Ctrl/⌘ + wheel / a touchpad pinch) zooms the transcript (`transcript-zoom.ts`), a file opened from the library
(`ArtifactPanel.tsx`, its own level) and the embedded browser page (`browser-page-zoom.ts`, applied in `browser-zoom.ts`) from 50 % to 250 %.
The curve lives in `shared/zoom.ts`; the wheel moves a target and each display frame eases toward
it in log space, so zooming in and out feel alike. The transcript uses CSS `zoom` on
`.transcript-inner`, so text reflows; the browser uses page zoom on the active tab's WebContents.
Each frame holds the point under the pointer (the middle of the view when the wheel is over the
toolbar). Transcript level is shared by every chat pane
(`localStorage` `rocket.transcriptZoom`); the document level is separate (`rocket.documentZoom`,
made by `createZoom`); browser level is shared by every tab (`browserZoom` in
`browser-tabs.json`). Ctrl + 0 resets the browser to 100 %. `tests/ui/zoom.spec.ts` checks
transcript easing and anchoring, and browser page zoom on the same curve.

### Long chats

A chat opens with its newest 20 turns (`TURN_PAGE`, `store.snapshot`). `ChatView.hasOlder` says
earlier ones exist; scrolling within a screen and a half of the top calls `loadOlder`, which
fetches the 20 before the first loaded (`chat.older`) and puts them above. `Transcript` keeps the
reader in place by the distance from the bottom, and tells a page put in above from a turn just
sent by the last turn's id. A `turn` event for a turn above the loaded ones waits until it is
fetched. Pages read items through `items_by_turn`, ordered by turn, so a page costs the same in
any chat.

A page leaves out the output of finished tool calls (most of a chat's bytes); a call carries
`outputLength`, and opening its step fetches the output (`item.output`, `loadOutput`). The turn in
flight keeps its output as it streams.

The window keeps the chat of every open tab, in any pane, current from live events, so returning
to a tab asks the host for nothing (`pruneViews`, `openChat`). A kept chat read far up returns to
its newest page when it comes back on screen (`newestPage`). `ChatMarkdown` caches its parse by
folder and text for the last 600 texts; a reply's last block is not cached while it streams.

Benchmarks: `npm run bench:transcript` and `npm run check:ui -- long-chat` (fixture and spec under
`tests/fixtures/long-chat.ts` and `tests/ui/long-chat.spec.ts`; output in `.artifacts/bench/`).

### Design reference library

An editable reference catalog and preparation skill for design work. See
[the library guide](design-library/README.md) to add references, edit notes and images, search
tags, or validate paths with `npm run design -- validate`. Catalog edits need no rebuild.
[DESIGN.md](DESIGN.md) records Rocket-specific conventions; other projects keep their own. Set
`ROCKET_DESIGN_LIBRARY` to use another folder. There is no in-app editor.

### Permissions

All four providers run unattended with full access to the chat's working folder and your shell.
There are no approval prompts yet.

### Self-check

The host keeps a journal, `journal.jsonl` in the profile folder (one JSON object per line, rotated
at 2 MB; `src/host/journal.ts`). It always records uncaught host errors, uncaught page errors
(sent over the renderer's port, once per message), host restarts seen by main, failed turns, tool
failures, and turns far slower than usual for their provider and model; every other turn is kept
as a timing line with its tokens when reported.

With `ROCKET_SELF_CHECK=1` the app serves three more tools to every provider
(`src/host/tools/self-check.ts`):

- `rocket_check` runs the chat folder's `typecheck` and `test` scripts and returns what failed (a
  failure also lands in the journal as a tool error).
- `rocket_diagnostics` reads the journal and the timing and token averages.
- `rocket_note` files what a model saw, why it thinks it happened and the change it would make.

Each chat is also told once, ahead of its next message, when new warnings or errors have arrived.
Notes edit nothing; changing code is still the user's request or the model's judgement about a
clear defect, as `CLAUDE.md` says.

The profile folder is `~/.config/Rocket-disposable` (Electron's `userData`), so the journal is
`~/.config/Rocket-disposable/journal.jsonl`; `tail -f` it to watch. `npm run simulate:slow-turn` writes a
fake slow turn from a `sim` provider to check detection. Those rows stay in the journal and the
timing averages, so set `ROCKET_DATA_DIR=<dir>` to use a scratch folder.

### Tool-call history

Rocket records shared MCP tool calls in `<profile>/tool-calls.db` (always on, never in prompts).
Pruning, redaction, the **Tools** panel, `npm run tools:telemetry`, and On / Deferred / Off settings
are documented in [tool-ledger.md](docs/tool-ledger.md) (`ToolsPanel.tsx`, `src/shared/tool-settings.ts`,
`tools/channel.ts`).
There is no MCP ledger tool.

### Desktop self-check

`npm run check:ui` builds the current source, runs unit tests and drives the real Electron app with
Playwright. By default it uses a private Xvfb display so it cannot steal your keyboard. On Linux it
needs `Xvfb`, `xvfb-run` and `xauth`; ImageMagick's `import` adds full-window screenshots. No
Playwright browser download is needed: it uses the project's Electron binary. Use
`npm run check:ui -- --visible` to watch on your desktop, or `-- --repeat-each=3` to run every
scenario three times with fresh profiles.

Each run keeps a timestamped directory under `.artifacts/ui/` with `runner.log`, `summary.json`,
`results.json` and an HTML report (`report/index.html`) holding named steps, screenshots, native
view bounds, the app log, the isolated journal and a Playwright trace. Open it with
`npx playwright show-report <run-directory>/report`. Failed runs exit nonzero and capture the UI
before closing; windows and the local web server close automatically, and profiles stay with the
report. SIGINT/SIGTERM stops the owned subprocess tree, including detached Electron processes
(TERM-resistant children are killed after a grace period); interrupted runs exit 130/143 and record
the failure in `summary.json`.

The suite exercises composer, panes, browser, library, tools panel, handoff, recovery, safeguards,
phone remote control, and related shell behavior — see scenarios in `tests/ui/` and the HTML report
for each run. The shell, embedded page and address dropdown are separate Playwright targets; native
view bounds and stacking are asserted directly. On X11, a whole-window capture may also record how
native views overlap.

The fixture (`tests/ui/app.ts`) uses a fresh marked profile and scratch workspace. All four
provider adapters are replaced by `src/host/ui-test.ts`, so real CLIs are never started. Before any
restored tab loads, the app and `persist:browser` sessions block HTTP/WebSocket origins outside the
local fixture, and new-tab home redirects to it. Responses wait for the test to observe the
stream, avoiding timing-dependent sleeps. The host, SQLite store, MessagePort and renderer are
real; the folder dialog returns the scratch workspace. This checks app behavior, not provider
authentication, CLI translation or native OS dialogs; `check:live` is the separate, explicitly
authorized provider integration check.

The safeguards scenarios deliberately remove the browser filter and damage native view layout,
then require the same assertions to reject those faults. A subprocess unit test checks ordinary
and detached descendants, including ones that ignore SIGTERM.

Add scenarios in `tests/ui/` (`rocket.spec.ts`, `safeguards.spec.ts`, `recovery.spec.ts`,
`question.spec.ts`, `chat-links.spec.ts`). Prefer accessible controls and observable state; do
not mutate renderer state to manufacture a passing UI. `ROCKET_UI_TEST=1` is reserved for this
runner and requires the marked profile before main or host opens the store; the runner supplies
`ROCKET_UI_TEST_ORIGIN` for its loopback server, and the hook is inactive outside UI test mode.

## Source file size hygiene

`npm run check:files` enforces a 1,400-line ceiling for production TypeScript and TSX files under
`src/`; test and spec files are excluded. The ceiling is intentionally high enough to keep a
cohesive provider adapter or protocol implementation together, while catching unusually large
files that are harder to review and safely change. Split a file by responsibility before it crosses
the ceiling. `npm run check` runs this guard with typecheck and unit tests, and `npm run check:ui`
runs it before the isolated desktop suite.

## Development hooks

- `ROCKET_SELF_CHECK=1` serves the self-check tools and nudges described above.
- `ROCKET_DATA_DIR=<dir>` moves the host's data (transcript, journal, tool channel). Main sets it
  to the profile folder; set it by hand only for scripts that run the host without the app.
- `ROCKET_USER_DATA=<dir>` uses another profile folder, so test runs never touch real chats.
- `ROCKET_CAPTURE=<file.png>` saves a picture of the UI after load; `ROCKET_CAPTURE_SCRIPT`,
  `ROCKET_CAPTURE_DELAY_MS` and `ROCKET_CAPTURE_EXIT=1` script a flow first and quit after.
- `npm run check:live -- claude codex cursor antigravity` runs a real conversation across
  providers without the UI. It uses a little of each subscription.
- `npm run demo:video` records a demo (`.artifacts/demo/run/demo.mp4`) of sending messages,
  switching between Claude, Codex and Cursor, and `browser_read` on a support portal. Like
  `check:ui`, it runs an isolated app on a private display with a fresh
  profile and a local site, and calls no model. Turns are scripted in `src/host/ui-demo.ts`, but
  their tool calls go through the real MCP channel. `scripts/demo-video.mjs` records at 2× and
  logs where each action happened; `scripts/demo-edit.py` adds camera zooms, the pointer, outlines
  on filled fields and captions, only cropping and resampling the recorded frames.

### Browser appearance

The workspace backdrop behind the chat and browser cards has a subtle grid of tiny olive dots,
matching the leaf background reference.

New tabs open **Home**, with a centered clock and date, standalone website shortcuts on the left
that can be dragged to any position on the canvas (`x`, `y` coordinates saved per shortcut in
`browser-appearance.json`), and a quick note at the top right. The monochrome Home button beside the address bar
returns the current tab to Home; Back can return to the previous page. **Add widget** enables the
clock, shortcuts, or quick note. Widgets can be hidden in Customize; shortcuts and the note also
have remove controls. Removing a widget retains its contents. Notes (up to 10,000 characters),
widget visibility, and existing appearance preferences persist in the profile and synchronize
across Home tabs. **Customize** controls the background and appearance. Search from the address bar. The settings button beside the address
bar opens the same controls.
Home keeps its existing document: Reload is disabled in the toolbar and menus, refresh shortcuts
do nothing on Home, and pressing Home again does not reload it.
Choose a background preset or upload a PNG, JPEG or WebP image (up to 5 MB), select a browser
accent, switch between Dark, Light and System appearance, and show or hide shortcuts. Settings
save automatically in the profile's `browser-appearance.json` and synchronize across new tabs.
Reset restores appearance defaults while retaining your shortcuts. Backgrounds apply to the start
page; theme and accent also apply to the browser toolbar and tabs. Websites keep their own styles.

The start page is `src/renderer/newtab.html`. A small CommonJS preload runs inside the sandboxed
browser view and exposes `window.rocketNewTab` only on the exact start page (main passes its
address as `--rocket-newtab-url`), so websites never see an extra global that checkout and bot
checks could read. Main still accepts preference requests only from the start page's main frame.
The shell action `browser.customize` opens the page with settings visible. Changes to this main
process wiring require restarting Rocket.
