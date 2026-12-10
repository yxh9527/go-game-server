# Progress

Latest scope is SPEC.md. Temporary predeal loss-candidate implementation was removed completely. Only wallet account/round-lock and snapshot removal retained in gogame. Atomic RPC submits and backend request IDs remain.

Validation: npm run typecheck passed; wallet and holdem suite 219/219 passed; Lottery go test ./dao ./unified passed including small-pool reservation idempotency and full-book scratch purchase. Full npm test running (session 16483).

Sibling Lottery changed: dao/unified_redis.go, dao/pool_policy.go (new), dao/scratch_store.go, dao/reservation_ledger_test.go, unified/service.go, unified/pool_control_decision.go, unified/scratch_test.go. Existing data-center modifications were not touched. Pool admission disabled; accounting, actual player balance checks and ledger release remain.

User-facing flow doc: doc/??????????-2026-12-09.md (use filesystem listing for Unicode filename). No deployment performed.

Completed: 219/219 related tests; typecheck passed; Lottery dao/unified tests passed. Full suite: 2047 passed, 41 failed; unmodified HEAD baseline: 2047 passed, identical 41 failure names. No new full-suite failures. Task changes restored after baseline comparison. No production deployment.

The user clarified updates run in Docker and supplied the production deployment shape. The Node-based packager was removed because the host libc cannot start Node 24. `scripts/update-docker-production.sh` is the sole update entry: it fast-forwards the source checkout, builds the JSC image, exports into a fresh staging directory, preserves live ecosystem.config.cjs, validates required JSC files, backs up and swaps the package, recreates the Compose services, checks health, and restores the backup on failure. It does not involve Lottery.

Validation: `bash -n scripts/update-docker-production.sh` passed. Docker is unavailable in this workspace, so no image build, export, service restart or rollback integration run was possible.

The 2026-12-10 game-server logs showed `SESSION_LOCK_TIMEOUT` in `withAccountLock`. `withSession` previously held that Redis account lock across the entire client game/finance action. It now locks only the brief lease verification, and disconnect cleanup no longer wraps the full cash-out in the same session lock. Wallet cash operations remain atomically serialized by the authoritative wallet. Related session/server lifecycle tests passed 55/55 and typecheck passed.
