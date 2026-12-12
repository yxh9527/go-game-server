# Progress Log

## Context Recovery Block

- Task: prevent iframe boot time from consuming the game response timeout and delaying `openGame` delivery.
- Shape: single-full.
- Progress: 7/7.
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

## Milestone 5: Start response timeout after Cocos readiness

- Status: DONE.
- What was done: updated the browser bridge to acknowledge `webHallEarly.take()`. Hall now keeps the 60-second Cocos startup watchdog until that acknowledgement, then starts the regular 30-second `gameLoaded` timer. The regular timer starts immediately when Cocos was already ready before the player clicked.
- Reason for follow-up: the new production log showed `openGame` was sent and cached immediately, but the Cocos runtime started 38 seconds later. The previous patch started the 30-second timer at the earlier transport-ready handshake.
- Validation: focused client-web bridge test passed 1/1; focused Hall tests passed 2/2; typecheck and production build passed. Full suites remain at client-web 112/114 and Hall 136/143 with the same failures as before this follow-up.
- Files changed: `client-web/src/http-handlers.ts`, `shared/hall-assets.ts`, `test/client-web/app.test.ts`, and `test/hall/web-types.test.ts`.
- Next step: complete.

## Milestone 6: Cache fingerprinted game assets

- Status: DONE.
- What was done: client-web now sends one-year immutable cache headers for static client files with content fingerprints. Mutable bootstrap files such as `paths.js` keep the existing revalidation behavior. Adapted/no-store scripts keep their existing response policy.
- Reason for follow-up: the latest browser trace shows fast room allocation and message delivery, followed by Cocos initialization and many asset retry frames. Cocos/browser subresource URLs and HTTP statuses were not present in the supplied console capture, so asset caching is a repeat-load improvement while the exact failing URL remains unverified.
- Validation: the fingerprinted-asset response test passed; `npm run typecheck`, Prettier, `git diff --check`, and `npm run build:prod` passed. Client-web full suite is 113/115. Its two existing failures are `local electronic entry and shared assets serve the captured game shell` and `client app serves the unmodified Next.js and lobby assets`.
- Files changed: `client-web/src/http-handlers.ts` and `test/client-web/app.test.ts`.
- Next step: complete.

## Milestone 7: Revalidate adapted main bundle

- Status: DONE.
- What was done: changed the adapted `assets/main/index.88f4e.js` route from `no-store` to ETag-based revalidation while leaving the adapted response bytes unchanged.
- Reason for follow-up: the user identified the 5.45MB main bundle URL. The route served it with `no-store`, which forced full retransmission on each iframe reload.
- Validation: the client HTTP test confirms the initial response is adapted and a matching `If-None-Match` request receives `304`. The client workspace full suite is 113/115 with the same two existing static-resource failures. Typecheck, Prettier, `git diff --check`, and production build passed.
- Files changed: `client-web/src/http-handlers.ts`, `test/client-web/app.test.ts`, and `test/client-web/service-types.test.ts`.
- Next step: complete.

## Final Summary

- Total milestones: 7.
- Completed: 7.
- Failed + recovered: 0.
- External unblock events: 0.
- Total retries: 0.
- Key result: the hall sends `openGame` on early iframe readiness, then starts the normal response timer only after the Cocos client consumes it. Cocos startup has a 60-second watchdog, while `gameLoaded` keeps the 30-second response limit. Fingerprinted Cocos/game resources use immutable caching, and the 5.45MB adapted Holdem main bundle uses ETag revalidation.
- Residual validation: typecheck, targeted tests, formatting, diff check, and production build pass. The exact slow/retrying resource URL is not in the supplied console log. Client-web full suite retains the two failures listed above, and Hall retains the seven failures listed under Milestone 4.
