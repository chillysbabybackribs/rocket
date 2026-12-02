# Tool-call ledger

Rocket records every shared MCP tool call in `<profile>/tool-calls.db` (SQLite). Recording is
always on; it does not depend on self-check mode or any MCP tool. The **Tools** panel in the app
reads the same store (`toolLedger.loadPanel`, `toolLedger.callDetail`, `toolLedger.setReview` on
the host port).

Each call has a start and an immutable finish, tool version, host build fingerprint, provider,
model and turn when known, redacted arguments, duration, outcome, structured error and artifact
paths. Unfinished calls from a previous host run are marked interrupted at startup. Recording
failures cannot change tool behavior. History stays out of session prompts; tool descriptions are
not rewritten automatically. Records are pruned after 30 days or beyond 10,000 finished or
previous-instance calls, at startup and every 100 starts; active calls and captures/traces are kept.

There is no MCP tool to query the ledger (`rocket_tool_ledger` was removed). Investigate through
the **Tools** place beside the chat or `npm run tools:telemetry`.

## Telemetry report

For a plain-language usage report (calls per tool, failure groups, never-used tools, definition
sizes), run `npm run tools:telemetry` and open the markdown under `.artifacts/tool-telemetry/`
(`--out <path>` picks the file). It reads `~/.config/Rocket` unless `ROCKET_DATA_DIR` names
another profile. Use `npm run tools:telemetry -- --reset` to wipe the ledger and start a fresh stats
period.

The same report is in the app (`ToolsPanel.tsx`, `tools.css`, design in
`docs/mockups/tool-telemetry.html`): configured definitions, usage, failure causes, and returned
content. Output measurements count UTF-8 text bytes and images at the Rocket MCP result boundary,
before transcript clipping; older calls are explicitly unmeasured. Large measured results can
suggest inspecting selected fields or artifact-backed summaries, without treating size alone as
waste.

Failure details distinguish explicitly linked successes, the next same-input success or repeated
failure in the same turn within ten minutes, and unknown outcomes. Automatic matches require the
same provider, chat, turn, tool version, operation and exact inputs; overlapping calls are excluded.
An inferred success does not prove task recovery. Reset asks twice; Copy as markdown includes
measurements and recovery. The `tools` place in the app map opens the panel.

## Tool settings (On / Deferred / Off)

The same panel decides which tools a model is offered (`src/shared/tool-settings.ts`, design in
`docs/mockups/tool-controls.html`). A strip at the top estimates the configured definition count
and size, in total and per provider. These estimates are not observed context or billing; deferred
overhead is assumed to be 60 bytes per tool.

Each tool is **On** (offered for upfront loading), **Deferred** (available through discovery) or
**Off** (not offered, and a call is refused with a message). The setting is global, and a provider
tab overrides it per tool; choices live in `tool-settings.json` in the profile (`ToolSettingsStore`),
which drops retired tool names on load. The channel (`tools/channel.ts`) applies them per provider
in `tools/list`: Off tools are left out, and each On tool carries `anthropic/alwaysLoad` (Claude)
or `antigravity/alwaysLoad` so only deferred tools wait for a lookup. Claude's tool search is on
only while a tool is deferred for it, and Antigravity's `toolBrief` covers only its deferred tools.
Codex and Cursor cannot defer yet, so a deferred tool is On for them. A change reaches a provider
when it next starts a session; a running one keeps the tools it began with.
