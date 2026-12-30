#!/bin/bash
# Runs the kit's tests on a local copy (never on a network share).
#   bash test.sh                  every tests/test_*.gd
#   bash test.sh tests/test_arcs.gd
set -e
cd "$(dirname "$0")"
G=${GODOT:-~/Applications/godot-4.7.2/Godot_v4.7.2-stable_linux.x86_64}
bash tools/get_engine.sh
L=~/.cache/auto-life-ttrpg-run
mkdir -p "$L"
rsync -a --delete --exclude .godot --exclude .git ./ "$L/"
cd "$L"
"$G" --headless --path . --import >/dev/null 2>&1 || true
if [ -n "$1" ]; then
	"$G" --headless --path . -s "$1" -- "${@:2}"
	exit
fi
fail=0
for t in tests/test_*.gd; do
	echo "== $t"
	"$G" --headless --path . -s "$t" 2>&1 | grep -v -e "^Godot Engine" -e "^$"
	[ "${PIPESTATUS[0]}" = 0 ] || fail=1
done
if command -v node >/dev/null; then
	echo "== alexandria/test (the code mod, with a real sidecar)"
	LIFE_RUN_DIR="$L" GODOT="$G" node --test --test-reporter=dot alexandria/test/*.test.mjs 2>&1 | tail -n 3
	[ "${PIPESTATUS[0]}" = 0 ] || fail=1
fi
exit $fail
