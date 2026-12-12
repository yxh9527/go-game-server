# Task Specification

## Task Shape

- **Shape**: single-full

## Goals

- Let the hall deliver a pending `openGame` message as soon as the game iframe's early bridge is ready.
- Start the normal 30-second game response timer after Cocos takes the cached `openGame` message, not while the iframe document is still booting.
- Keep a 60-second watchdog for Cocos startup failures.
- Cache content-fingerprinted client assets as immutable so repeat iframe starts can reuse them.
- Revalidate the adapted large Holdem main bundle with ETag so unchanged code returns `304` instead of retransmitting the full script.

## Non-Goals

- Diagnose or change production network routing, nginx, or game asset hosting.
- Modify original Cocos bundles or deploy the change.

## Constraints

- Keep all static client resources unchanged and inject the handshake through the tracked HTTP handler.
- Use exact, guarded adapters for the exported hall `_app` bundle.
- Preserve the iframe source/origin checks and existing open-game message format.

## Environment

- **Project root**: `D:\project\gogame`
- **Language/runtime**: TypeScript and browser JavaScript, Node.js 24.14.1+
- **Package manager**: npm workspaces
- **Test framework**: Node.js test runner with `tsx`
- **Build command**: `npm run build:prod`

## Deliverables

- Early iframe-ready handshake and phase-specific timeout behavior.
- Regression tests for the hall bundle adapter and client bridge.

## Done-When

- [ ] Tests prove early `openGame` delivery, Cocos-consumption acknowledgement, the adjusted timeout boundary, and immutable asset headers.
- [ ] Type checking and targeted tests pass.
- [ ] Production build succeeds without rewriting original client bundles.

## Final Validation Command

```powershell
npm run typecheck; node --import tsx --test --test-name-pattern "hall serves the early iframe handshake|asset adapters preserve" test/hall/web-types.test.ts; node --import tsx --test --test-name-pattern "main script serves the spectator replay fix" test/client-web/app.test.ts; npm run build:prod
```
