# Docker Production Update Script

## Goal

Provide a server-side command that pulls the gogame source, builds the JSC Docker image, exports a staged production bundle, preserves the server's production CJS settings, migrates the Match listener to the Compose container port, replaces the mounted bundle, recreates the Compose stack, and rolls back only if the switched deployment fails its local readiness checks.

## Constraints

- Use the existing `docker compose build hall` and `/usr/local/bin/gogame-tool export-production` paths.
- Never export over the active production directory.
- Preserve `/opt/gogame/production/ecosystem.config.cjs` and `/opt/gogame/static`.
- Remove stale Compose containers with `down --remove-orphans`, never `down -v`.
- Require an explicit maintenance confirmation before stopping running services.
- Do not run the slow public-WebSocket deployment validator in the update transaction.
- Preserve a backup and report its path after success.

## Deliverables

- `scripts/deploy-docker.sh`
- Docker deployment documentation with invocation and recovery behavior.

## Validation

- `bash -n scripts/deploy-docker.sh`
- `shellcheck scripts/deploy-docker.sh` when available
- Targeted repository type checks and deployment-related tests
- Dry-run/static verification of paths, entrypoint, port migration and Compose cleanup order
