#!/usr/bin/env bash
# Deploy one commit of this fork to hades (the Plane host in AWS account
# 736969241603, ap-south-2). Runs as root ON hades. It is started by
# .github/workflows/deploy-hades.yml over SSM Run Command on every push to
# master; it can also be run by hand on hades:
#
#   bash /data/plane-build/plane/deployments/hades/deploy.sh <full-commit-sha>
#
# It automates AWSCCInfra/runbooks/redeploy-plane-fork-on-hades.md:
#   1. clone the commit, build plane-backend:wit-<sha7> and plane-frontend:wit-<sha7>
#   2. pg_dump the database, back up docker-compose.yaml
#   3. point web, api, worker, beat-worker and migrator at the new tags
#   4. run the migrator to completion BEFORE recreating api (schema first)
#   5. recreate api, worker, beat-worker, web; wait for HTTP 200
#   6. on any failure after step 3, restore the compose file and restart the
#      old images. Migrations are NOT reversed: ours are additive, so the old
#      image runs against the migrated schema (see the runbook's Roll back).
#   6b. once Plane is healthy, build plane-mcp:wit-<sha7> from apps/mcp-server and
#      swap the MCP container (/data/plane-mcp); if it does not answer, the old one
#      is restored. Never rolls Plane back.
#   7. remove old wit-* images; the Docker root (/) is short on space
#
# What it deliberately does not touch: admin, space, live and proxy stay on the
# stock makeplane images, and the bind-mounted patches in /data/plane/custom
# (base.py, core.py, the admin JS) are left as they are.
set -Eeuo pipefail

SHA_FULL=${1:?usage: deploy.sh <full commit sha>}
[[ $SHA_FULL =~ ^[0-9a-f]{40}$ ]] || { echo "not a full commit sha: $SHA_FULL" >&2; exit 2; }
SHA=${SHA_FULL:0:7}
TAG=wit-$SHA
TS=$(date -u +%Y%m%dT%H%M%SZ)
REPO_URL=${REPO_URL:-https://github.com/osidigital-deps/plane.git}
PLANE_DIR=/data/plane
BUILD_ROOT=/data/plane-build
SRC=$BUILD_ROOT/plane
LOG_DIR=$BUILD_ROOT/logs
LOG=$LOG_DIR/deploy-$TAG-$TS.log
COMPOSE=$PLANE_DIR/docker-compose.yaml
COMPOSE_BACKUP=$COMPOSE.pre-$TAG-$TS
KEEP_BUILDS=3 # wit-* builds kept for rollback, besides the ones running

mkdir -p "$LOG_DIR" "$PLANE_DIR/backups"
exec 9>/var/lock/plane-deploy.lock
flock -n 9 || { echo "another deploy is running" >&2; exit 3; }

step() { echo "[$(date -u +%H:%M:%S)] $*"; }
fail_tail() { echo "---- last lines of $LOG ----"; tail -n 60 "$LOG" || true; }

compose() { (cd "$PLANE_DIR" && docker compose "$@"); }

current_tag() { # current_tag backend|frontend
  sed -n "s/^ *image: plane-$1:\(wit-[0-9a-f]*\) *$/\1/p" "$COMPOSE" | head -n1
}

# ---------------------------------------------------------------- 1. build
PREV_BACKEND=$(current_tag backend)
PREV_FRONTEND=$(current_tag frontend)
step "deploying $TAG (running: backend $PREV_BACKEND, frontend $PREV_FRONTEND); log $LOG"

if [[ $PREV_BACKEND == "$TAG" && $PREV_FRONTEND == "$TAG" ]]; then
  step "$TAG is already deployed; nothing to do"
  exit 0
fi

avail_gb() { df --output=avail -BG / | tail -n1 | tr -dc 0-9; }
if (( $(avail_gb) < 10 )); then
  step "only $(avail_gb) GB free on /; pruning build cache older than 3 days"
  docker builder prune -f --filter until=72h >>"$LOG" 2>&1 || true
fi

step "fetching $SHA_FULL"
rm -rf "$SRC"
git init -q "$SRC"
git -C "$SRC" fetch -q --depth 1 "$REPO_URL" "$SHA_FULL"
git -C "$SRC" checkout -q FETCH_HEAD

build() { # build <image> <dockerfile> <context>
  if docker image inspect "$1" >/dev/null 2>&1; then
    step "$1 already built"
    return
  fi
  step "building $1"
  if ! docker build --progress=plain -t "$1" -f "$SRC/$2" "$SRC/$3" >>"$LOG" 2>&1; then
    step "build of $1 failed"; fail_tail; exit 1
  fi
}
build "plane-backend:$TAG" apps/api/Dockerfile.api apps/api
build "plane-frontend:$TAG" apps/web/Dockerfile.web .

# --------------------------------------------------------------- 2. backups
DUMP=$PLANE_DIR/backups/plane-pre-$TAG-$TS.sql.gz
step "pg_dump to $DUMP"
docker exec plane-plane-db-1 sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' | gzip >"$DUMP"
gzip -t "$DUMP"
(( $(stat -c %s "$DUMP") > 1000000 )) || { step "dump is suspiciously small; stopping before any change"; exit 1; }
cp -p "$COMPOSE" "$COMPOSE_BACKUP"

# ------------------------------------------------------- 3. switch the tags
sed -i -E \
  -e "s/^( *image: plane-backend:)wit-[0-9a-f]+ *$/\1$TAG/" \
  -e "s/^( *image: plane-frontend:)wit-[0-9a-f]+ *$/\1$TAG/" \
  "$COMPOSE"
[[ $(current_tag backend) == "$TAG" && $(current_tag frontend) == "$TAG" ]] ||
  { step "could not rewrite image lines in $COMPOSE"; cp -p "$COMPOSE_BACKUP" "$COMPOSE"; exit 1; }

# ------------------------------------------------- 3b. secrets from SSM
# The Anthropic API key for the AI weekly timesheet summary is kept in SSM Parameter Store
# (/plane/anthropic-api-key, SecureString), never in git or in the SSM command. The new backend image reads
# it with boto3 under the instance role (AmazonSSMManagedInstanceCore allows ssm:GetParameter), and it
# reaches the app containers through .env and the compose file's app-env block. Never fails the deploy:
# without a key the summary page writes plain notes.
ENV_FILE=$PLANE_DIR/.env
KEY=$(docker run --rm --network host --entrypoint python "plane-backend:$TAG" -c '
import boto3
ssm = boto3.client("ssm", region_name="ap-south-2")
print(ssm.get_parameter(Name="/plane/anthropic-api-key", WithDecryption=True)["Parameter"]["Value"])
' 2>/dev/null || true)
if [[ $KEY == sk-ant-* ]]; then
  TMP_ENV=$(mktemp)
  grep -v '^ANTHROPIC_API_KEY=' "$ENV_FILE" >"$TMP_ENV" || true
  printf 'ANTHROPIC_API_KEY=%s\n' "$KEY" >>"$TMP_ENV"
  install -m 600 "$TMP_ENV" "$ENV_FILE"
  rm -f "$TMP_ENV"
  step "Anthropic API key loaded from SSM"
else
  step "no Anthropic API key at /plane/anthropic-api-key; AI summaries will write plain notes"
fi
unset KEY
grep -q '^ *ANTHROPIC_API_KEY:' "$COMPOSE" ||
  sed -i -E 's/^( *)LLM_BASE_URL: (.*)$/&\n\1ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY:-}/' "$COMPOSE"

rollback() {
  step "ROLLING BACK to backend $PREV_BACKEND, frontend $PREV_FRONTEND"
  cp -p "$COMPOSE_BACKUP" "$COMPOSE"
  compose up -d --no-deps --pull never api worker beat-worker web >>"$LOG" 2>&1 || true
  step "rolled back; compose file restored from $COMPOSE_BACKUP; database dump $DUMP"
  fail_tail
  exit 1
}
trap rollback ERR

# ---------------------------------------------------------- 4. migrations
step "running migrator"
compose up -d --no-deps --pull never migrator >>"$LOG" 2>&1
for _ in $(seq 120); do # up to 10 minutes
  read -r STATUS CODE RESTARTS < <(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.RestartCount}}' plane-migrator-1)
  [[ $STATUS == exited || $RESTARTS -gt 0 ]] && break
  sleep 5
done
docker logs plane-migrator-1 2>&1 | grep -E 'Applying|Error|Traceback' | tail -n 40 || true
if [[ $STATUS != exited || $CODE != 0 || $RESTARTS -gt 0 ]]; then
  step "migrator did not finish cleanly (status=$STATUS exit=$CODE restarts=$RESTARTS)"
  docker logs --tail 60 plane-migrator-1 >>"$LOG" 2>&1 || true
  false # -> rollback
fi

# ------------------------------------------------------- 5. app containers
step "recreating api, worker, beat-worker, web"
compose up -d --no-deps --pull never api worker beat-worker web >>"$LOG" 2>&1

healthy=0
for _ in $(seq 36); do # up to 3 minutes; api returns 502 for ~30 s while warming up
  web=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:8096/ || true)
  api=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:8096/api/instances/ || true)
  if [[ $web == 200 && $api == 200 ]]; then healthy=1; break; fi
  sleep 5
done
if (( ! healthy )); then
  step "health check failed (web=$web api=$api)"
  docker logs --tail 60 plane-api-1 >>"$LOG" 2>&1 || true
  false # -> rollback
fi
for c in plane-api-1 plane-worker-1 plane-beat-worker-1 plane-web-1; do
  [[ $(docker inspect -f '{{.State.Status}}' "$c") == running ]] || { step "$c is not running"; false; }
done
trap - ERR
step "deployed $TAG: web=$web api=$api"
compose ps --format '{{.Service}}\t{{.Image}}\t{{.Status}}' | grep -E '^(web|api|worker|beat-worker|migrator)\b' || true

# -------------------------------------------------------- 6b. MCP server
# The Plane MCP server (apps/mcp-server, the OSI fork of plane-mcp-server) is built from the same commit and
# swapped in only after Plane itself is healthy. Its failure never rolls Plane back: the previous MCP compose
# file and image are restored and the deploy still succeeds, with the MCP problem in the log.
MCP_DIR=/data/plane-mcp
MCP_COMPOSE=$MCP_DIR/docker-compose.yml
MCP_TEMPLATE=$SRC/deployments/hades/plane-mcp.compose.yml
mcp_up() { (cd "$MCP_DIR" && docker compose up -d --pull never) >>"$LOG" 2>&1; }
mcp_answers() { # the HTTP endpoint answers (any status) and the container is running
  local code
  for _ in $(seq 24); do # up to 2 minutes
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://100.121.200.121:8211/http/api-key/mcp || true)
    if [[ $code != 000 && $(docker inspect -f '{{.State.Status}}' plane-mcp 2>/dev/null) == running ]]; then
      return 0
    fi
    sleep 5
  done
  return 1
}
if [[ -f $SRC/apps/mcp-server/Dockerfile && -f $MCP_TEMPLATE && -d $MCP_DIR ]]; then
  if ! docker image inspect "plane-mcp:$TAG" >/dev/null 2>&1; then
    step "building plane-mcp:$TAG"
    docker build --progress=plain -t "plane-mcp:$TAG" "$SRC/apps/mcp-server" >>"$LOG" 2>&1 || step "MCP build failed; keeping the running MCP"
  fi
  if docker image inspect "plane-mcp:$TAG" >/dev/null 2>&1; then
    cp -p "$MCP_COMPOSE" "$MCP_COMPOSE.bak-$TS" 2>/dev/null || true
    sed "s/__TAG__/$TAG/" "$MCP_TEMPLATE" >"$MCP_COMPOSE"
    if mcp_up && mcp_answers; then
      step "MCP server running plane-mcp:$TAG"
    else
      step "MCP server did not come up on plane-mcp:$TAG; restoring the previous one"
      docker logs --tail 40 plane-mcp >>"$LOG" 2>&1 || true
      if [[ -f $MCP_COMPOSE.bak-$TS ]]; then cp -p "$MCP_COMPOSE.bak-$TS" "$MCP_COMPOSE" && mcp_up || true; fi
    fi
  fi
  # keep the running MCP image and the previous wit-* build; drop older ones
  RUNNING_MCP=$(docker inspect -f '{{.Config.Image}}' plane-mcp 2>/dev/null || true)
  docker images plane-mcp --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' | grep -E $'\tplane-mcp:wit-' | sort -r |
    cut -f2 | grep -vx -e "$RUNNING_MCP" | tail -n +2 | xargs -r docker rmi >>"$LOG" 2>&1 || true
  find "$MCP_DIR" -maxdepth 1 -name 'docker-compose.yml.bak-*' -mtime +30 -delete || true
fi

# ---------------------------------------------------------------- 7. tidy up
step "removing old builds (keeping $TAG and $KEEP_BUILDS before it)"
for repo in plane-backend plane-frontend; do
  docker images "$repo" --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' |
    grep -E $'\t'"$repo"':wit-[0-9a-f]+$' | sort -r | cut -f2 |
    grep -vx -e "$repo:$TAG" -e "plane-backend:$PREV_BACKEND" -e "plane-frontend:$PREV_FRONTEND" |
    tail -n +$((KEEP_BUILDS + 1)) |
    xargs -r docker rmi >>"$LOG" 2>&1 || true
done
docker image prune -f >>"$LOG" 2>&1 || true
find "$LOG_DIR" -name 'deploy-*.log' -mtime +30 -delete || true
step "done; $(avail_gb) GB free on /"
