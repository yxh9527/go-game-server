# Progress

## Recovery Block

- Task: deliver a reliable gogame Docker build-and-update script for the external test server.
- Shape: single-full.
- Progress: 4/4.
- Current: complete.
- Files: `.codex-tasks/20261211-docker-deploy-script/TODO.csv`.
- Next: user runs the script on the test server during its maintenance window.

## Decisions

- Use the existing exported bundle and preserve the active server CJS file.
- Fix only the known Match listener value `10040` to the Compose listener `11040` in the staged CJS.
- Skip the public WebSocket validator during deployment because it may wait on external network paths unrelated to container health.
- On Ctrl-C or any failed readiness check after the switch, remove only the Compose project containers, restore the previous package, and restart it.

## Completed Milestones

2. Added staged JSC/JS build and export, preserves production config, migrates Match to 11040, cleans verified stopped stale containers, and restores the old package on a failed switched deployment. `bash -n`, help, and confirmation guard checks passed.
3. Documented invocation, maintenance confirmation, deployment behavior, and backup retention in `doc/Docker部署.md`.

4. Shell syntax (`bash -n`), help, missing-confirmation refusal, invalid-format refusal, stale-container-name matcher, and `git diff --check` all passed. A Docker daemon is not available in this workstation, so the full server deployment path remains unexecuted here.
