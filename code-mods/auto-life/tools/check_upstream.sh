#!/bin/bash
# Keeps the kit in step with the Auto-Life engine (owner, 2026-12-10: the game and the TTRPG versions stay close
# until a good point to diverge). Compares the pin in engine.json with auto-life main, runs every kit test on main,
# and with --repin moves the pin to main when they all pass.
#   bash tools/check_upstream.sh            check only
#   bash tools/check_upstream.sh --repin    check, and repin to main if green
set -e
cd "$(dirname "$0")/.."
read -r REPO PIN < <(python3 -c 'import json; d=json.load(open("engine.json")); print(d["repo"], d["commit"])')
MAIN=$(git ls-remote "$REPO" refs/heads/main | cut -f1)
if [ "$MAIN" = "$PIN" ]; then
	echo "up to date: the kit is pinned to auto-life main ${MAIN:0:7}"
	exit 0
fi
echo "auto-life main is ${MAIN:0:7}, the kit is pinned to ${PIN:0:7}: testing the kit on main"
OUT=$(mktemp)
if ENGINE_COMMIT=$MAIN bash test.sh > "$OUT" 2>&1; then ok=1; else ok=0; fi
grep -E "^==|passed|FAIL|SCRIPT ERROR" "$OUT" || true
rm -f /tmp/kit-upstream.$$
bash tools/get_engine.sh > /dev/null
if [ $ok = 1 ] && [ "$1" = "--repin" ]; then
	python3 - "$MAIN" <<'PY'
import json, sys
d = json.load(open("engine.json")); d["commit"] = sys.argv[1]
open("engine.json", "w").write(json.dumps(d, indent="\t") + "\n")
PY
	echo "repinned to ${MAIN:0:7}: commit engine.json"
elif [ $ok = 1 ]; then
	echo "green on main: run with --repin to move the pin"
else
	echo "RED on main: the kit needs a change (or the engine does) before repinning"
	exit 1
fi
