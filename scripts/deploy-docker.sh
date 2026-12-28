#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash scripts/deploy-docker.sh --confirm-maintenance [--format jsc|js]

Pulls the source, builds the production image, exports a staged package,
preserves the server's production settings, and updates Docker Compose.
USAGE
}

format=jsc
confirmed=0
while (($#)); do
  case "$1" in
    --confirm-maintenance) confirmed=1 ;;
    --format)
      shift
      (($#)) || { echo "--format requires jsc or js" >&2; exit 2; }
      format=$1
      ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

if [[ $confirmed != 1 ]]; then
  echo "Refusing to stop running services without --confirm-maintenance." >&2
  usage >&2
  exit 2
fi
if [[ $format != jsc && $format != js ]]; then
  echo "Unsupported server format: $format" >&2
  exit 2
fi

repo_dir=/root/games/go/game-server
production_dir=/opt/gogame/production
static_dir=/opt/gogame/static
compose_file=compose.yaml
image=gogame-node:production
stamp="$(date +%Y%m%d%H%M%S)-$$"
stage_dir=
backup_dir="${production_dir}.backup.${stamp}"
services_stopped=0
package_switched=0

cleanup_stale_compose_containers() {
  local service ids id details name image_name compose_service running
  local -a services=(logServer game-server-1 game-server-2 game-server-3 game-server-4 slots match hall)
  for service in "${services[@]}"; do
    ids=$(docker ps -aq --filter "name=_gogame-${service}-1")
    [[ -n $ids ]] || continue
    while IFS= read -r id; do
      [[ -n $id ]] || continue
      details=$(docker inspect --format '{{.Name}}|{{.Config.Image}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Running}}' "$id")
      IFS='|' read -r name image_name compose_service running <<<"$details"
      if [[ $name != /*_gogame-${service}-1 || $image_name != "$image" || $compose_service != "$service" ]]; then
        echo "Refusing to remove an unverified container collision: $details" >&2
        return 1
      fi
      if [[ $running == true ]]; then
        echo "A stale container is still running; inspect before removing: $details" >&2
        return 1
      fi
      echo "Removing stopped stale container $name"
      docker rm "$id" >/dev/null
    done <<<"$ids"
  done
}

cleanup_stage() {
  if [[ -n ${stage_dir:-} && -d $stage_dir ]]; then
    rm -rf -- "$stage_dir"
  fi
}

# hall pulls in match, game servers and logServer. A slots outage must not roll them back.
start_services() {
  docker compose -f "$compose_file" up -d --no-build --force-recreate --wait --wait-timeout 180 hall || return 1
  if ! docker compose -f "$compose_file" up -d --no-build --no-deps --force-recreate slots; then
    echo "WARNING: slots failed to start; inspect 'docker compose logs slots' and restart it separately." >&2
  fi
}

restore_previous_package() {
  local failed_dir="${production_dir}.failed.${stamp}"
  set +e
  docker compose -f "$compose_file" down --remove-orphans || return 1
  if ((package_switched)); then
    if [[ -d $production_dir ]]; then
      mv "$production_dir" "$failed_dir" || return 1
    fi
    [[ -d $backup_dir ]] || {
      echo "Previous package backup is missing: $backup_dir" >&2
      return 1
    }
    mv "$backup_dir" "$production_dir" || return 1
  fi
  cleanup_stale_compose_containers || return 1
  start_services
}

on_exit() {
  local status=$?
  trap - EXIT INT TERM
  if ((status != 0)); then
    if ((package_switched)); then
      echo "Deployment failed; restoring previous package $backup_dir" >&2
      restore_previous_package || echo "Automatic restore failed; inspect Compose and package paths." >&2
    elif ((services_stopped)); then
      echo "Deployment stopped before package switch; restarting current package." >&2
      cleanup_stale_compose_containers || true
      start_services || echo "Automatic restart failed; inspect Compose." >&2
    fi
  fi
  cleanup_stage
  exit "$status"
}

on_signal() {
  echo "Received $1; running deployment recovery before exit." >&2
  exit 130
}
trap on_exit EXIT
trap 'on_signal INT' INT
trap 'on_signal TERM' TERM

cd "$repo_dir"
if [[ -n $(git status --porcelain) ]]; then
  echo "Source tree is not clean; commit or remove local changes before deployment." >&2
  exit 1
fi
git pull --ff-only

if [[ ! -d $production_dir || -L $production_dir || ! -s $production_dir/ecosystem.config.cjs ]]; then
  echo "Active production package/config is missing or not a regular directory: $production_dir" >&2
  exit 1
fi
if [[ ! -d $static_dir || -L $static_dir ]]; then
  echo "Static asset directory is missing or is a symlink: $static_dir" >&2
  exit 1
fi
[[ -s $static_dir/hall/21/0/index.html ]] || { echo "Hall template missing" >&2; exit 1; }
if [[ ! -s $static_dir/client/slots/common/go_brand_loader.js ]]; then
  echo "WARNING: slots static assets are missing." >&2
fi
if [[ -e $backup_dir ]]; then
  echo "Backup path already exists: $backup_dir" >&2
  exit 1
fi

docker compose -f "$compose_file" config --quiet
docker compose -f "$compose_file" build --build-arg "GOGAME_SERVER_FORMAT=$format" hall

stage_dir=$(mktemp -d "${production_dir}.next.XXXXXX")
docker run --rm --user 0 --entrypoint /usr/local/bin/gogame-tool \
  --mount "type=bind,source=$stage_dir,target=/export" \
  "$image" export-production

# The export already contains a generated CJS config; force-copy avoids cp -i aliases.
cp -Lfp "$production_dir/ecosystem.config.cjs" "$stage_dir/ecosystem.config.cjs"

# Match listens on 11040 in the container; Compose publishes it on host port 10040.
old_match_port=$(grep -Ec 'server_port:[[:space:]]*10040([,}]|$)' "$stage_dir/ecosystem.config.cjs" || true)
new_match_port=$(grep -Ec 'server_port:[[:space:]]*11040([,}]|$)' "$stage_dir/ecosystem.config.cjs" || true)
if [[ $old_match_port == 1 && $new_match_port == 0 ]]; then
  match_tmp=$(mktemp "${stage_dir}/ecosystem.config.cjs.XXXXXX")
  awk '{ sub(/server_port:[[:space:]]*10040/, "server_port: 11040"); print }' \
    "$stage_dir/ecosystem.config.cjs" >"$match_tmp"
  mv "$match_tmp" "$stage_dir/ecosystem.config.cjs"
elif [[ $old_match_port != 0 || $new_match_port != 1 ]]; then
  echo "Expected one Match port of 10040 or 11040; found old=$old_match_port new=$new_match_port" >&2
  exit 1
fi

extension=$([[ $format == jsc ]] && printf jsc || printf js)
required_files=(
  ecosystem.config.cjs
  build-manifest.json
  shared/cjs-manifest.json
  "shared/rpc/game-routes.${extension}"
  "hall/src/boot.${extension}"
  "hall/src/client/http-handlers.${extension}"
  "slots/src/boot.${extension}"
  "game-server/src/boot.${extension}"
  "match/src/boot.${extension}"
  "game-server/src/games/holdem/history.${extension}"
)
for file in "${required_files[@]}"; do
  if [[ ! -s $stage_dir/$file ]]; then
    echo "Exported package is missing: $stage_dir/$file" >&2
    exit 1
  fi
done

if [[ ! -s $stage_dir/ecosystem.config.cjs ]]; then
  echo "Exported candidate is missing ecosystem.config.cjs: $stage_dir" >&2
  exit 1
fi

# mktemp creates the staging directory as 0700 and the export helper runs as
# root.  The second validation container runs as the image's gogame user, so
# make the complete candidate readable before validating it there.
chown -R 10001:10001 "$stage_dir"

docker run --rm --user 0 --entrypoint node \
  --mount "type=bind,source=$stage_dir,target=/candidate,readonly" \
  "$image" --check /candidate/ecosystem.config.cjs
# Reject an old mounted PM2 topology before stopping any live service.
docker run --rm --env GOGAME_DOCKER=1 --env NODE_PATH=/Server/node_modules --entrypoint node \
  --mount "type=bind,source=$stage_dir,target=/candidate,readonly" \
  "$image" -e '
    const { apps } = require("/candidate/ecosystem.config.cjs");
    const config = name => JSON.parse(apps.find(a => a.name === name).env.GOGAME_SERVICE_CONFIG);
    const hall = config("gogame-hall");
    if (apps.some(a => a.name === "gogame-client-web") || !hall.public?.hall_url ||
        hall.public.client_url !== hall.public.hall_url)
      throw Error("Migrate the mounted ecosystem.config.cjs to a single hall origin before deploying");
    const slots = apps.some(a => a.name === "gogame-slots") && config("gogame-slots");
    if (slots.server_ip !== "0.0.0.0" || slots.server_port !== 9748)
      console.warn("WARNING: check the separately managed slots endpoint and PM2 configuration");
  '
services_stopped=1
echo "Removing this Compose project's containers, not its volumes."
docker compose -f "$compose_file" down --remove-orphans
cleanup_stale_compose_containers
mv "$production_dir" "$backup_dir"
package_switched=1
mv "$stage_dir" "$production_dir"
stage_dir=

start_services
curl --fail --silent --show-error http://127.0.0.1:11042/health
curl --fail --silent --show-error http://127.0.0.1:11042/index.html -o /dev/null
curl --fail --silent --show-error http://127.0.0.1:10040/health
docker compose -f "$compose_file" ps

package_switched=0
services_stopped=0
trap - EXIT INT TERM
echo "Deployment complete. Previous package retained at $backup_dir"
