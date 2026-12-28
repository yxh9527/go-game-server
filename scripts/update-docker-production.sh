#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_root=${GOGAME_SOURCE_DIR:-$(cd -- "$script_dir/.." && pwd)}
production=${GOGAME_PRODUCTION_DIR:-/opt/gogame/production}
image=${GOGAME_DOCKER_IMAGE:-gogame-node:production}
parent=$(dirname -- "$production")
stamp=$(date +%Y%m%d%H%M%S)
stage=""
backup="${production}.backup.${stamp}"
failed="${production}.failed.${stamp}"
stop_attempted=0
completed=0

# Slots is an optional production endpoint while paid slots remain disabled.
# Do not let its independent health state roll back the cash-game deployment.
start_services() {
  docker compose -f "$source_root/compose.yaml" up -d --no-build --force-recreate --wait --wait-timeout 180 \
    logServer match game-server-1 game-server-2 game-server-3 game-server-4 hall
  if ! docker compose -f "$source_root/compose.yaml" up -d --no-build --no-deps --force-recreate slots; then
    echo "WARNING: slots failed to start; inspect 'docker compose logs slots'" >&2
  fi
}

rollback() {
  rc=$?
  trap - EXIT
  trap '' INT TERM
  if [[ $rc -ne 0 && $completed -eq 0 ]]; then
    echo "Update failed; restoring the previous gogame package." >&2
    set +e
    if [[ $stop_attempted -eq 1 ]]; then
      docker compose -f "$source_root/compose.yaml" stop
    fi
    if [[ -d "$backup" ]]; then
      if [[ -e "$production" ]]; then
        if mv -- "$production" "$failed"; then
          echo "Failed package retained at $failed" >&2
        else
          echo "Could not quarantine the failed production package; backup retained at $backup" >&2
        fi
      fi
      if [[ ! -e "$production" ]]; then
        mv -- "$backup" "$production"
      fi
    fi
    if [[ $stop_attempted -eq 1 && -d "$production" ]]; then
      start_services
    fi
  fi
  if [[ -n "$stage" && -d "$stage" ]]; then
    case "$stage" in
      "$parent"/production.next.*) rm -rf -- "$stage" ;;
      *) echo "Refusing to remove unexpected staging path: $stage" >&2 ;;
    esac
  fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cd -- "$source_root"
git pull --ff-only

test -s "$production/ecosystem.config.cjs"
test ! -L "$production"
test ! -e "$backup"
test ! -e "$failed"
docker compose -f "$source_root/compose.yaml" config --quiet
echo "Building gogame Docker image ($image, JSC)..."
docker compose -f "$source_root/compose.yaml" build --build-arg GOGAME_SERVER_FORMAT=jsc hall

stage=$(mktemp -d "$parent/production.next.XXXXXX")
echo "Exporting a fresh production package to $stage..."
docker run --rm --user 0 \
  --entrypoint /usr/local/bin/gogame-tool \
  --mount "type=bind,source=$stage,target=/export" \
  "$image" export-production

command cp -Lfp -- "$production/ecosystem.config.cjs" "$stage/ecosystem.config.cjs"
for file in \
  ecosystem.config.cjs \
  shared/cjs-manifest.json \
  shared/rpc/game-routes.jsc \
  hall/src/boot.jsc \
  game-server/src/boot.jsc; do
  test -s "$stage/$file" || {
    echo "Production package is missing: $stage/$file" >&2
    exit 1
  }
done

chown -R 10001:10001 "$stage"
echo "Stopping gogame services and switching the production package..."
stop_attempted=1
docker compose -f "$source_root/compose.yaml" stop
mv -- "$production" "$backup"
mv -- "$stage" "$production"
stage=""

start_services
echo "Checking hall health..."
curl -fsS http://127.0.0.1:11042/health
echo "Checking production deployment dependencies and public routes..."
docker compose -f "$source_root/compose.yaml" exec -T hall /usr/local/bin/gogame-tool validate-deployment /Server

completed=1
trap - EXIT INT TERM
echo "Update completed. Previous production package retained at $backup"
