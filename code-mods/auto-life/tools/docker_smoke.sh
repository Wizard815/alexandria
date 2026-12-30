#!/bin/sh
# Builds the sidecar image and checks it end to end: health, a refused request without the token, create + advance
# a world, non-root, the world kept after a container restart (the /data volume), the HEALTHCHECK, and no lore in the
# image. Needs only Docker and git: the checks run in a throwaway python:3.12-slim container on a private network,
# so it also works inside a Docker-only box (for example the RaidLab workshop container). Removes what it made.
#   sh tools/docker_smoke.sh
set -e
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "docker not found"; exit 2; }
IMG=auto-life-sidecar:smoke N=auto-life-smoke TOK=smoke-$$-$(date +%s)
cleanup() { docker rm -f $N >/dev/null 2>&1 || true; docker volume rm $N >/dev/null 2>&1 || true; docker network rm $N >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker build -q -f docker/sidecar.Dockerfile -t $IMG . >/dev/null
docker network create $N >/dev/null
docker run -d --init --name $N --network $N -e LIFE_TOKEN=$TOK -v $N:/data $IMG >/dev/null
check() { docker run --rm -i --network $N -e TOK=$TOK -e MODE=$1 python:3.12-slim python - <<'PY'
import json, os, sys, time, urllib.request as u, urllib.error as ue
B, H = "http://auto-life-smoke:8095", {"X-Life-Token": os.environ["TOK"]}
def req(p, body=None, h=H):
	r = u.Request(B + p, data=None if body is None else json.dumps(body).encode(), headers=h, method="GET" if body is None else "POST")
	try:
		with u.urlopen(r, timeout=120) as x: return x.status, json.load(x)
	except ue.HTTPError as e: return e.code, None
for _ in range(60):
	try: req("/health", h={}); break
	except Exception: time.sleep(1)
bad = 0
def want(name, got, w):
	global bad
	print(("ok   " if got == w else "FAIL ") + name + ("" if got == w else " (got %r, want %r)" % (got, w))); bad |= got != w
if os.environ["MODE"] == "first":
	want("health", req("/health", h={})[1]["ok"], True)
	want("no token is refused", req("/w/smoke/status", h={})[0], 401)
	want("create", req("/w/smoke/create", {"world": "continent", "seed": 3})[1]["day"], 0)
	want("advance 30 days", req("/w/smoke/advance", {"days": 30})[1]["day"], 30)
else:
	want("world kept after restart", req("/w/smoke/status")[1]["day"], 30)
sys.exit(bad)
PY
}
fail=0
check first || fail=1
[ "$(docker exec $N id -u)" = 10001 ] && echo "ok   runs as non-root" || { echo "FAIL runs as non-root"; fail=1; }
docker restart $N >/dev/null
check again || fail=1
for _ in $(seq 40); do [ "$(docker inspect $N --format '{{.State.Health.Status}}')" = healthy ] && break; sleep 2; done
[ "$(docker inspect $N --format '{{.State.Health.Status}}')" = healthy ] && echo "ok   healthcheck" || { echo "FAIL healthcheck"; fail=1; }
L=$(docker run --rm --entrypoint sh $IMG -c 'find /app \( -name "*.lk" -o -name plans.md -o -name CLAUDE.md -o -path "*/private*" \) | wc -l')
[ "$L" = 0 ] && echo "ok   no lore in the image" || { echo "FAIL $L lore files in the image"; fail=1; }
exit $fail
