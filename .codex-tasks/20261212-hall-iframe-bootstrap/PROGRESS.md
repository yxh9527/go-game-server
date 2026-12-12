# Progress Log

## Context Recovery Block

- Task: prevent iframe boot time from consuming the game response timeout and delaying `openGame` delivery.
- Shape: single-full.
- Progress: 4/4.
- Current: complete.
- Files: `.codex-tasks/20261212-hall-iframe-bootstrap/TODO.csv`.
- Next: no further implementation steps.

## Milestone 1: Confirm startup timeline

- Status: DONE.
- What was done: attachment shows room allocation completed in 37ms, pending `openGame` was emitted 33 seconds later, and `gameLoaded` arrived 5.3 seconds after that. The iframe URL is assigned after one second, while the hall currently sends the pending message only from iframe `onLoad`.
- Key decision: add a child-to-parent readiness message from `webHallEarly.js`, which is loaded before the client module script, then start the normal game response timeout at message delivery.
- Validation: attachment inspection and current `_app` and `webHallEarly.js` source review.
- Next step: Milestone 2 — implement startup handshake and timeout phases.

## Milestone 2: Implement startup handshake

- Status: DONE.
- What was done: appended a `webHallReady` notification to the served early client bridge, made the hall send a pending `openGame` on that handshake, and allowed 60 seconds for iframe bootstrap before switching back to the normal 30-second game response timeout.
- Key decision: preserve the existing `onLoad` fallback and frame source check so old clients continue to receive pending messages.
- Validation: source anchors reviewed; focused regression tests added for the HTTP-served early bridge and bundle adaptation.
- Next step: Milestone 3 — run focused regression tests.

## Milestone 3: Verify regression coverage

- Status: DONE.
- What was done: added tests for the served client bridge executing `webHallReady`, the mounted Hall `_app` response handling the handshake, the 60-second iframe bootstrap watchdog, the 30-second post-handoff game timeout, and configured-origin validation.
- Validation: `npm run typecheck` passed. The focused Hall tests passed 2/2 and the client HTTP bridge test passed 1/1. Prettier and `git diff --check` passed.
- Next step: Milestone 4 — run the production build and record broader suite results.

## Milestone 4: Build and final validation

- Status: DONE.
- What was done: `npm run build:prod` completed and produced 12,676 production files.
- Full workspace results: client-web passed 112/114. Its remaining failures are `local electronic entry and shared assets serve the captured game shell` and `client app serves the unmodified Next.js and lobby assets`. Hall passed 136/143. Its remaining failures are `op29 uses authenticated shared proof query without joining, charging or standing a player`, `production hall refuses missing and frozen financial game mappings before returning room credentials`, `electronic op 38 publishes the catalog and independent hot and new rankings without player history or launch URLs`, `room-list-refresh.test.ts`, `installed hall chunks render shared badges and visible cards for every hundred game`, `IP hall serves configured iframe origin and keeps login parameters without redirect loops`, and `independent hall apps adapt refreshed assets for their own iframe origins`. The new startup tests pass independently; the cause of the remaining full-suite failures was not established in this task.
- Files changed: `shared/hall-assets.ts`, `client-web/src/http-handlers.ts`, `test/client-web/app.test.ts`, and `test/hall/web-types.test.ts`.
- Next step: complete.

## Final Summary

- Total milestones: 4.
- Completed: 4.
- Failed + recovered: 0.
- External unblock events: 0.
- Total retries: 0.
- Key result: the hall receives iframe readiness before full document load, sends the queued `openGame`, and starts the normal game response timer only after the handoff. The iframe bootstrap phase has a 60-second watchdog.
- Residual validation: typecheck, targeted tests, formatting, diff check, and production build pass. Broader client-web and Hall test runs retain the failures listed above.
