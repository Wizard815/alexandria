#!/usr/bin/env bash
# Build the game for the web into web/ (what the code mod serves). Needs Godot 4.7.2 and its export templates
# (Editor > Manage Export Templates, or the .tpz from github.com/godotengine/godot/releases). The wasm file only
# changes with the Godot version; a rebuild mostly changes index.pck.
set -euo pipefail
cd "$(dirname "$0")/../game"
GODOT="${GODOT:-godot}"
"$GODOT" --headless --import >/dev/null 2>&1 || true
mkdir -p ../web
"$GODOT" --headless --export-release "Web" ../web/index.html
echo "Built: $(cd ../web && ls)"
