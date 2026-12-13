#!/usr/bin/env bash
# The game's headless checks (layout, quick fights, the demo Alexandria, the GM and player views).
set -euo pipefail
cd "$(dirname "$0")/../game"
GODOT="${GODOT:-godot}"
"$GODOT" --headless --import >/dev/null 2>&1 || true
"$GODOT" --headless -s res://tests/test_delve_game.gd
