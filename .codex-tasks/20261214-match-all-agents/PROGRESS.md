# Progress

- Shape: single-full
- Progress: 5/5
- Current: complete
- Files: .codex-tasks/20261214-match-all-agents/TODO.csv
- Next: deploy coordinated service updates per doc/协议/比赛全代理发布.md. Live backend deployment is outside completed local verification.

Creation and signup must preserve per-agent isolation. Existing web-api/config.yaml and user-generated NewAdminclient/web-manager outputs are outside the change scope.

Implemented current-agent creation plus platform all-agent creation and existing-match copy. All-agent publish opens signup for independent agent rows. Data-center transaction stores a durable frozen result list and config hash. Same-ID retries replay existing matches and publish their current projection again. web-api selects targets server-side from gp_agent. Browser random ID uses crypto.getRandomValues for compatibility with the user's HTTP IP admin entry.

Passed focused tests so far: Node endpoint/service/scope tests 8/8, web-api platform permission/body target tests, data-center replay/create/rollback/config-conflict tests, and actual frontend modules exercised in isolated Chromium including all-agent selection/results/retry ID.

Final validation passed:

- Node permission/service/release tests (9) and storage facade tests (19).
- Actual Hall op=35 responses from test gateway identities each returned only that agent's published match. Retry after a simulated start preserved the original game-server owner and blind clock via full authoritative snapshots.
- Go publication creation/replay/frozen-result/config-conflict/rollback tests, controller role and browser-target replacement tests, and app table-model tests.
- web-api and data-center Go builds. The first data-center build failed copying its binary to C temp due to insufficient disk space. Building the same code to a temporary D workspace output succeeded; the verification binary was removed.
- NewAdminclient final build passed with its existing Browserslist/bundle-size warnings. Isolated Chromium passed the selected-agent edit and all-agent-copy/publication/retry UI flow alongside the earlier visual editors.
- gogame typecheck and final build:prod passed. Both repositories passed diff checks.

No live API, Redis, MySQL, or deployment was exercised. Existing web-api/config.yaml and NewAdminclient/web-manager generated artifacts were preserved. Publication table initialization is managed by app/tables/gogame ManagerModels through the existing web-api startup InitMysqlDb.
