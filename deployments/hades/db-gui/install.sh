#!/usr/bin/env bash
# Installs or updates the database GUIs on hades (pgAdmin, RedisInsight) and adds the haea-c2 broker to
# the stack's Kafka UI. Run as root on hades, from the deploy checkout:
#
#   sudo bash /data/plane-build/plane/deployments/hades/db-gui/install.sh
#
# Safe to rerun: it rewrites the connection lists, keeps pgAdmin's and RedisInsight's data, and only adds
# the Kafka cluster once.
#
# Passwords live in SSM (SecureString), never in git or on the command line:
#   /hades/db-gui/pgadmin-password       pgAdmin login (admin@oneenginehq.com)
#   /hades/db-gui/redisinsight-password  RedisInsight basic auth (admin)
# The database passwords themselves are read from the running database containers and stay on hades.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
DIR=/data/db-gui
STACK=/data/stack
REGION=ap-south-2
step() { printf '\n== %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
install -d -m 750 "$DIR"

step "1. passwords from SSM"
# hades has no aws CLI; the Plane backend image has boto3, and the instance role may read parameters
BACKEND=$(docker inspect -f '{{.Config.Image}}' plane-api-1)
read_param() {
  docker run --rm --network host --entrypoint python "$BACKEND" -c '
import sys, boto3
print(boto3.client("ssm", region_name=sys.argv[2]).get_parameter(Name=sys.argv[1], WithDecryption=True)["Parameter"]["Value"])
' "$1" "$REGION"
}
PGADMIN_PASSWORD=$(read_param /hades/db-gui/pgadmin-password)
RI_PASSWORD=$(read_param /hades/db-gui/redisinsight-password)
[[ -n $PGADMIN_PASSWORD && -n $RI_PASSWORD ]] || { echo "missing SSM parameters" >&2; exit 1; }

# keep the encryption key across runs, or RedisInsight cannot read the passwords it already saved
RI_ENCRYPTION_KEY=$(grep -s '^RI_ENCRYPTION_KEY=' "$DIR/.env" | cut -d= -f2- | tr -d "'" || true)
[[ -n $RI_ENCRYPTION_KEY ]] || RI_ENCRYPTION_KEY=$(openssl rand -hex 32)
REDISINSIGHT_HASH=$(printf '%s' "$RI_PASSWORD" | docker run --rm -i caddy:2.11-alpine caddy hash-password)
[[ $REDISINSIGHT_HASH == \$2* ]] || { echo "could not hash the RedisInsight password" >&2; exit 1; }

umask 077
# single quotes: compose would otherwise expand the $ signs in the bcrypt hash
{
  printf "PGADMIN_PASSWORD='%s'\n" "${PGADMIN_PASSWORD//\'/}"
  printf "RI_ENCRYPTION_KEY='%s'\n" "$RI_ENCRYPTION_KEY"
  printf "REDISINSIGHT_HASH='%s'\n" "$REDISINSIGHT_HASH"
} >"$DIR/.env"
[[ $PGADMIN_PASSWORD != *\'* ]] || echo "warning: single quotes were dropped from the pgAdmin password" >&2
unset PGADMIN_PASSWORD RI_PASSWORD

step "2. Postgres connections for pgAdmin"
# container name | label | maintenance database (user and password come from the container's env)
PG_TARGETS='plane-plane-db-1|Plane|plane
stack-postgres-1|Stack (TimescaleDB)|main
openbot-postgres-1|openbot|openbot
rakazo-postgres-1|rakazo|rakazo'
python3 - "$DIR" "$PG_TARGETS" <<'PY'
import json, subprocess, sys
out, targets = sys.argv[1], sys.argv[2]
servers, pgpass = {}, []
def esc(v):  # .pgpass escapes : and \
    return v.replace("\\", "\\\\").replace(":", "\\:")
for i, line in enumerate(targets.strip().splitlines(), 1):
    container, label, db = line.split("|")
    try:
        env = json.loads(subprocess.check_output(["docker", "inspect", "-f", "{{json .Config.Env}}", container]))
    except subprocess.CalledProcessError:
        print(f"  skip {label}: {container} is not running")
        continue
    env = dict(e.split("=", 1) for e in env)
    user = env.get("POSTGRES_USER", "postgres")
    servers[str(i)] = {
        "Name": label, "Group": "hades", "Host": container, "Port": 5432,
        "MaintenanceDB": db, "Username": user, "SSLMode": "prefer",
        "PassFile": "/pgpass", "ConnectionParameters": {"sslmode": "prefer", "passfile": "/pgpass", "connect_timeout": 10},
    }
    pgpass.append(f"{container}:5432:*:{esc(user)}:{esc(env.get('POSTGRES_PASSWORD', ''))}")
    print(f"  {label}: {user}@{container}/{db}")
with open(f"{out}/servers.json", "w") as f:
    json.dump({"Servers": servers}, f, indent=2)
with open(f"{out}/pgpass", "w") as f:
    f.write("\n".join(pgpass) + "\n")
PY
install -d -m 700 -o 5050 -g 0 "$DIR/pgadmin"
chown 5050:0 "$DIR/pgpass" "$DIR/servers.json"
chmod 600 "$DIR/pgpass"
chmod 640 "$DIR/servers.json"

step "3. start pgAdmin and RedisInsight"
install -d -m 700 -o 1000 -g 1000 "$DIR/redisinsight"
install -m 644 "$HERE/docker-compose.yml" "$DIR/docker-compose.yml"
install -m 644 "$HERE/Caddyfile" "$DIR/Caddyfile"
docker compose -p db-gui -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" up -d --remove-orphans

step "4. Redis connections for RedisInsight"
for _ in $(seq 60); do
  docker compose -p db-gui -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" exec -T redisinsight \
    node -e 'fetch("http://127.0.0.1:5540/api/info").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' && break
  sleep 2
done
# Accept the first-run agreements (the EULA, and encrypting saved passwords with RI_ENCRYPTION_KEY;
# no analytics or notifications). Until then RedisInsight refuses to save a connection with a password.
docker compose -p db-gui -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" exec -T redisinsight node -e '
fetch("http://127.0.0.1:5540/api/settings", { method: "PATCH", headers: { "content-type": "application/json" },
  body: JSON.stringify({ agreements: { eula: true, encryption: true, analytics: false, notifications: false } }) })
  .then(r => { if (!r.ok) { console.error("  agreements: FAILED " + r.status); process.exit(1); } })'
# container name | label
REDIS_TARGETS='plane-plane-redis-1|Plane (Valkey)
stack-redis-1|Stack
haea-c2-redis-1|haea-c2'
REDIS_JSON=$(python3 - "$REDIS_TARGETS" <<'PY'
import json, subprocess, sys
dbs = []
for line in sys.argv[1].strip().splitlines():
    container, label = line.split("|")
    try:
        cmd = json.loads(subprocess.check_output(["docker", "inspect", "-f", "{{json .Config.Cmd}}", container]))
    except subprocess.CalledProcessError:
        print(f"  skip {label}: {container} is not running", file=sys.stderr)
        continue
    db = {"name": label, "host": container, "port": 6379}
    if "--requirepass" in cmd:
        db["password"] = cmd[cmd.index("--requirepass") + 1]
    dbs.append(db)
print(json.dumps(dbs))
PY
)
# adds the ones RedisInsight does not have yet, by name; passwords travel on stdin, never in argv
printf '%s' "$REDIS_JSON" | docker compose -p db-gui -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" exec -T redisinsight node -e '
let s = ""; process.stdin.on("data", d => s += d).on("end", async () => {
  const api = "http://127.0.0.1:5540/api/databases";
  const have = new Set((await (await fetch(api)).json()).map(d => d.name));
  for (const db of JSON.parse(s)) {
    if (have.has(db.name)) { console.log(`  ${db.name}: already there`); continue; }
    const r = await fetch(api, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(db) });
    console.log(`  ${db.name}: ${r.ok ? "added" : "FAILED " + r.status + " " + (await r.text())}`);
  }
});'
unset REDIS_JSON

step "5. haea-c2 broker in the stack's Kafka UI"
# Through haea-c2's Tailscale listener: inside the containers both brokers are called `kafka`.
if grep -q 'KAFKA_CLUSTERS_1_NAME' "$STACK/docker-compose.yml"; then
  echo "  already there"
else
  cp -p "$STACK/docker-compose.yml" "$STACK/docker-compose.yml.bak-$(date +%Y%m%d-%H%M%S)-haea-c2-kafka-ui"
  sed -i -E 's|^( *)- KAFKA_CLUSTERS_0_NAME=hades$|&\n\1- KAFKA_CLUSTERS_1_NAME=haea-c2\n\1- KAFKA_CLUSTERS_1_BOOTSTRAPSERVERS=100.121.200.121:29092|' \
    "$STACK/docker-compose.yml"
  grep -q 'KAFKA_CLUSTERS_1_NAME' "$STACK/docker-compose.yml" || { echo "could not edit the Kafka UI service" >&2; exit 1; }
  (cd "$STACK" && docker compose up -d --no-deps kafka-ui)
fi

step "6. HTTPS on the tailnet (tailscale serve)"
# Tailscale terminates TLS with a certificate for this machine's tailnet name and forwards to localhost;
# the config survives reboots. Needs HTTPS certificates turned on for the tailnet (admin console, DNS).
TS_NAME=$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")')
for port in 8212 8213; do
  tailscale serve --bg --https="$port" "http://127.0.0.1:$port" >/dev/null
done
tailscale serve status

step "done"
docker compose -p db-gui -f "$DIR/docker-compose.yml" --env-file "$DIR/.env" ps --format '{{.Service}}\t{{.Status}}'
cat <<EOF

pgAdmin       https://$TS_NAME:8212   admin@oneenginehq.com / SSM /hades/db-gui/pgadmin-password
RedisInsight  https://$TS_NAME:8213   admin / SSM /hades/db-gui/redisinsight-password
Kafka UI      https://kafka-ui.oneenginehq.com  (clusters: hades, haea-c2)
EOF
