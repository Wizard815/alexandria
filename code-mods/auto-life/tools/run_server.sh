#!/bin/bash
# Runs the sidecar locally from a copy of this repo (fetching the pinned engine first).
#   LIFE_TOKEN=secret LIFE_PORT=8095 bash tools/run_server.sh
set -e
cd "$(dirname "$0")/.."
G=${GODOT:-~/Applications/godot-4.7.2/Godot_v4.7.2-stable_linux.x86_64}
bash tools/get_engine.sh
L=~/.cache/auto-life-ttrpg-server
mkdir -p "$L"
rsync -a --delete --exclude .godot --exclude .git ./ "$L/"
cd "$L"
"$G" --headless --path . --import >/dev/null 2>&1 || true
exec "$G" --headless --path . -s server/life_server.gd
