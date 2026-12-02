# Browser collection execution

**Status (2026-10-20):** Shipped foundation; see README **Browser** and **Browser tools** for the
operator-facing contract. This file tracks executor internals and follow-ups.

The previous escalation-ladder proposal is superseded. Native search, HTTP, session requests,
rendered reads, screenshots and CDP are complementary capabilities chosen for the task.

## Implemented foundation

`src/host/browser-jobs.ts` owns structured jobs, dependency scheduling, bounded concurrency,
HTTP collection and result persistence. `src/host/browser-job-resources.ts` serializes
same-tab browser ops and grants exclusive access for raw CDP and other session-wide work within
the job executor. CLI `run`, `status`, `cancel` and MCP `browser_jobs`
(`src/host/tools/collection.ts`) share this executor.

### Plan examples

Use `after:["step-id"]` for dependencies. Browser arguments can bind an earlier saved result with
`{"$ref":"step-id","path":["id"]}`; the binding adds its dependency automatically. Missing paths
fail the consuming step.

```json
{"concurrency":4,"steps":[
  {"id":"html","operation":{"kind":"http","url":"https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API"}},
  {"id":"robots","operation":{"kind":"http","url":"https://developer.mozilla.org/robots.txt"}},
  {"id":"screenshot","operation":{"kind":"browser","op":{"op":"screenshot","tab":"t1"}}}
]}
```

```json
{"steps":[
  {"id":"tab","operation":{"kind":"browser","op":{"op":"open","background":true}}},
  {"id":"navigate","operation":{"kind":"browser","op":{"op":"goto","tab":{"$ref":"tab","path":["id"]},"url":"https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API"}}},
  {"id":"shot","after":["navigate"],"operation":{"kind":"browser","op":{"op":"screenshot","tab":{"$ref":"tab","path":["id"]},"png":true}}}
]}
```

Each operation saves its full result. HTTP preserves original bytes and headers; HTML extraction
is an additional artifact. Screenshots are binary files. Browser steps with an explicit tab (or an
`open` that returns one) snapshot the tab's request log before and after the operation. After
`goto`, `follow`, and url-bearing `read`/`open`, the executor waits for the network to go quiet
(plan `networkCapture.quietMs` / `maxWaitMs`, default 500 ms / 8 s) before fetching bodies. By
default it skips fonts, images, bundler chunks, stylesheets, and common tracker beacons; set
`networkCapture.includeStatic: true` to keep everything. Saved bodies (up to 5 MB each) land in
`<stepId>/network/`; the step artifact lists `network` and `networkFiltered` when rows were
omitted. Failures skip dependent steps, while independent steps continue. A terminal manifest
records individual successes and failures.

Cancellation aborts HTTP and prevents queued browser operations; already active browser calls
finish. Explicit tab operations acquire per-tab locks across jobs; raw CDP, session-wide operations and
implicit targets acquire exclusive access. These locks apply to jobs, not direct CLI calls or
user interaction. Output bindings infer dependencies. Within each chat scope a job reuses its
own work tab for untargeted steps. A read without a URL can use the current page before the
job opens a work tab. Use a tab ID to target an existing tab. Jobs clean up their own background
tabs unless `cleanupTabs` is false, and report cleanup failures. The `reads` step always closes
its individual page tabs, including on cancellation.

## Remaining work

- ~~Extend job resource coordination to direct `npm run browser --` calls~~ — shared `browserTabLocks` / `withBrowserLock` (host, CLI, MCP, jobs).
- ~~Move existing fan-out readers into the executor~~ — plan step kind **`reads`** (see `playbooks/`).
- Add discovery processors over saved network artifacts (link extract, JSON index, sitemap hints).
- Capture CDP events to disk where a step opts in; extend capture to implicit-tab browser ops if needed.
- Extend abort propagation into main, and persist recoverable job lifecycle state across restarts.
- Replace implicit text-length waiting and automatic latest-JSON attachment with explicit options.
- Validate with real workloads for evidence completeness, latency, output size and interference.

Rocket's own evidence records are informational. Missing records do not imply a provider failed
to read a source. Successful collection through other mechanisms remains valid evidence.

## Running a job

Copy a plan from `playbooks/`. For a plan that drives an existing tab, replace its tab ID with the
one shown by `npm run browser -- tabs`.

```sh
npm run browser -- run playbooks/spa-tab-walk.plan.json
npm run browser -- status <job-id>
```

Open the returned manifest and inspect each step's result. For a plan that starts with public
pages in parallel, use `playbooks/parallel-glance.plan.json`.

### Explicitly deferred (not required for your test pass)

Discovery processors on saved network, opt-in CDP event capture, durable job state across restarts,
explicit wait/attach options, and a formal “real workload” benchmark suite — see **Remaining work**
above.

### Unrelated working tree noise

If `git status` shows edits under `handoff`, `chat-history`, or deleted `tool-review`, that is
separate from the browser foundation; safe to ignore for browser testing or revert when you tidy.
