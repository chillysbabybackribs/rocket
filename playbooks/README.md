# Web playbooks (collection jobs)

Copy or pass these plans to **`browser_jobs`** (`action: start`) or **`npm run browser -- run <plan.json>`**.
Artifacts land under `<profile>/browser-results/jobs/<id>/`. Use **`status`** while running; read step JSON on disk — not the chat.

## Operations

| Kind | Use |
|------|-----|
| **`http`** | Machine docs (`.md`, JSON, robots) without rendering |
| **`browser`** | Any `BrowserAgentOp`: `goto`, `read`, `eval`, `click`, `screenshot`, `fetch`, `cdp`, … |
| **`reads`** | Many URLs in parallel (background tabs, auto-close) — like `browser_read` `urls` |

Plan fields: **`concurrency`**, **`networkCapture`** (`quietMs`, `maxWaitMs`, `includeStatic`), **`cleanupTabs`**.

## Shell vs MCP

- **Shell** (`npm run browser -- …`) — same browser session and locks as jobs; no prompt schema cost.
- **MCP** — `browser_jobs` for campaigns; `browser_read` for one page; mutation via shell or future steps.

## Files

- **`public-machine-sources.plan.json`** — HTTP-only recon (pricing md, sitemap, llms)
- **`spa-tab-walk.plan.json`** — one tab, goto chain + optional read
- **`parallel-glance.plan.json`** — `reads` step for multiple URLs

Replace `TAB_ID` with a real tab (e.g. `t2`) before running tabbed plans.


## Quick test checklist

1. Log in on a tab; note its id (`t2`, …).
2. Replace `TAB_ID` / tab fields in the playbook you copy.
3. `npm run browser -- run playbooks/<name>.plan.json` → note job id.
4. Read `<profile>/browser-results/jobs/<id>/manifest.json` and step folders on disk.
5. See **`docs/browser-batch-plan.md`** → *Completion checkpoint* for scope and deferred work.
