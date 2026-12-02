# Live visual lab

A standalone browser experiment using the installed, authenticated Codex CLI. No production Rocket code or database is imported. This is a live model harness, not the scripted mockup.

Run from the repository root:

```sh
node scripts/visual-harness/server.mjs
```

The server prints a loopback URL with a session token. Open that exact URL with `npm run open -- '<url>'`. Keep the process running. Every Send makes a real Codex request and uses the signed-in subscription. It uses the CLI default model with user configuration ignored; it does not select or promise a particular model version. Calls run read-only in the experiment directory with instructions not to use tools. This is a local trusted-user experiment, not a production sandbox or multi-user service.

Ask a question, select a generated chat step, and follow up. Revisions remain selectable from their original messages. New revisions never select themselves or change the current camera. Overview resets the camera. Ask about this places the selected scene in the next message's context. Hover or focus a step for details. New conversation archives the conversation and clears the screen. Upload PNG, JPEG or WebP before the first visual guide; source images remain unchanged. Use a new conversation to switch sources.

The model returns a bounded declarative JSON contract (boxes, text, ellipses, arrows and scene regions). The viewer creates DOM elements and never executes model markup. A response can stay text. There are no domain/question branches. Outputs, model events and session state are saved in `.artifacts/visual-harness/<run>/`.

Current boundaries: Codex only; images and illustrations only; no PDF service, live website interaction, unrestricted spatial region selection, named animation states or automatic screenshot self-review. The visible diagram is a draft preview for human review. Follow-ups pass the recent messages and current guide in a fresh CLI request rather than resuming a provider session. Earlier session source files are not a production revisioned asset store. The harness is meant to test model-authored scene content and user interaction before building those services.

To restore a run, set `VISUAL_HARNESS_DIR` to its absolute artifact directory and optionally `VISUAL_HARNESS_PORT` to the original port. The token is recovered from `connection.json`. Restarted in-progress requests require retry. Stop cancels the current CLI process group; it never closes Rocket.

Checks without paid model requests:

```sh
node --test scripts/visual-harness/*.test.mjs
```

Live validation on 18 October 2026: Codex authored a queue/stack diagram, then added a comparison scene on a follow-up. The current camera remained identical after revision 2 arrived. This checks one subject, not general-purpose accuracy. More held-out subjects and image requests are still needed.
