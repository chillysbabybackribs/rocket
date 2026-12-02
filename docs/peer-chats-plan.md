# Peer chats — design (not implemented)

**Status:** Deferred. An earlier `<peer-running>` injection + `chat export` path was removed as too bulky; this doc is ideas only until a slimmer redesign.

## Problem

Models in different Rocket chats (same folder) need stable chat ids and a lightweight way to see what a peer is doing without huge MCP payloads or per-turn transcript dumps in every prompt.

## What exists today (without peer-chat features)

| Mechanism | What it gives |
|-----------|----------------|
| **Chat ids** | UUID per chat; panes/tabs are views. |
| **`<agent-environment>`** | Pane index, side panel, other pane titles + `running`. |
| **Handoff** (`handoff.ts`) | When you switch providers, missed turns as text; budget drops name `chat_history` for the rest. |
| **`<others>`** (teamwork) | Who is working now; finished turns in other chats since your last turn (one-line summaries). |
| **`chat_history` MCP** | Search or read transcripts by chat id (optional tool). |
| **`npm run rocket --`** | `chat list`, `chat new`, `send`, `where`, `go`, `act` — shell control, not peer read. |

## Design directions (future)

- Small passive roster or signal when a peer is **running** (id + model), not full transcript bytes in context.
- Read path: explicit pull (CLI or file) only when the model chooses, with incremental cursors for streaming turns.
- No new MCP catalog tools for list/read/send if shell + files suffice.

Non-goals until redesign: auto-export on every turn, multi-peer `<peer-running>` blocks, transcript files under the profile by default.
