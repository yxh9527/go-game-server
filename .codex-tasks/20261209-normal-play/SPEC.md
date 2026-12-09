# Online normal game flow (latest user instruction)

1. Balance increments/decrements use authoritative atomic operations with idempotency.
2. Remove game-server whole-room rollback and permanent account/round locks.
3. Temporarily assume pool budget sufficient; defer win/loss control.

Do not change normal dealing or introduce forced losing hands. No production restart or deployment is authorized by this implementation work.

Scope: gogame wallet and sibling gogames/lottery admission policy. Existing sibling data-center user_center.go changes predate this task and must remain untouched.
