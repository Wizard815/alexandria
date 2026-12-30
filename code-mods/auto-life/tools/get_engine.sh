#!/bin/bash
# Fetches the Auto-Life engine at the commit pinned in engine.json and copies in what the kit needs:
# addons/auto_life_world/ (the engine), worlds/continent/, tests/data/fantasy_vale.json and eco_vale.json (test worlds).
# They are gitignored here: the engine lives in its own repo (github.com/Wizard815/auto-life).
set -e
cd "$(dirname "$0")/.."
read -r REPO COMMIT < <(python3 -c 'import json; d=json.load(open("engine.json")); print(d["repo"], d["commit"])')
# Try another engine without changing the pin: ENGINE_REPO (a URL or a local auto-life checkout) and ENGINE_COMMIT.
REPO=${ENGINE_REPO:-$REPO}
COMMIT=${ENGINE_COMMIT:-$COMMIT}
if [ ${#COMMIT} -lt 40 ] || [ -n "$ENGINE_REPO" ]; then
	FULL=$(git ls-remote "$REPO" 2>/dev/null | awk -v c="$COMMIT" '$1 ~ "^"c || $2 == "refs/heads/"c {print $1; exit}')
	[ -n "$FULL" ] && COMMIT=$FULL
fi
C=~/.cache/auto-life-ttrpg-engine/$COMMIT
if [ ! -d "$C/addons/auto_life_world" ]; then
	rm -rf "$C"; mkdir -p "$C"
	git -C "$C" init -q
	git -C "$C" fetch -q --depth 1 "$REPO" "$COMMIT"
	git -C "$C" checkout -q FETCH_HEAD
fi
rsync -a --delete "$C/addons/auto_life_world/" addons/auto_life_world/
mkdir -p worlds tests/data
rsync -a --delete "$C/worlds/continent/" worlds/continent/
cp "$C/tests/data/fantasy_vale.json" tests/data/fantasy_vale.json
[ -f "$C/tests/data/eco_vale.json" ] && cp "$C/tests/data/eco_vale.json" tests/data/eco_vale.json
echo "engine: auto-life ${COMMIT:0:7}"
