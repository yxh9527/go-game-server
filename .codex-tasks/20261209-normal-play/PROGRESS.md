# Progress

Latest scope is SPEC.md. Temporary predeal loss-candidate implementation was removed completely. Only wallet account/round-lock and snapshot removal retained in gogame. Atomic RPC submits and backend request IDs remain.

Validation: npm run typecheck passed; wallet and holdem suite 219/219 passed; Lottery go test ./dao ./unified passed including small-pool reservation idempotency and full-book scratch purchase. Full npm test running (session 16483).

Sibling Lottery changed: dao/unified_redis.go, dao/pool_policy.go (new), dao/scratch_store.go, dao/reservation_ledger_test.go, unified/service.go, unified/pool_control_decision.go, unified/scratch_test.go. Existing data-center modifications were not touched. Pool admission disabled; accounting, actual player balance checks and ledger release remain.

User-facing flow doc: doc/??????????-2026-12-09.md (use filesystem listing for Unicode filename). No deployment performed.

Completed: 219/219 related tests; typecheck passed; Lottery dao/unified tests passed. Full suite: 2047 passed, 41 failed; unmodified HEAD baseline: 2047 passed, identical 41 failure names. No new full-suite failures. Task changes restored after baseline comparison. No production deployment.

Gogame-only package script added at scripts/package-game-server-update.ts and exposed as npm run package:game-server-update. Verified a generated CommonJS package at dist/game-server-update-20261209T045848Z; includes only game-server, paired shared, manifests and temporary-pool notice. Typecheck passes. Script does not upload or restart.
