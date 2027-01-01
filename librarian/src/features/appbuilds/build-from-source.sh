#!/usr/bin/env bash
# Alexandria: get the newest app for this computer from your server, or build it from source
# when the server has none yet, install it over the old one, and give a build the server lacked
# back to it, so the next person on this kind of computer just updates.
#
# The server hands this out with the sign-in part filled in (features/appbuilds), either as a
# one-time Terminal command (always builds):
#   curl -fsSL '<server>/api/apps/source/build.sh?t=<ticket>' | bash -s -- '<server>'
# or from the updater file (Update Alexandria.command), every run:
#   curl -fsSL '<server>/api/apps/source/run.sh?k=<key>' | bash -s -- '<server>'
#
# It needs: macOS with the Xcode Command Line Tools, or Linux with WebKitGTK 4.1 headers. Rust
# and Node are installed under your home folder if they are missing (nothing needs sudo).
# Work happens in ~/.alexandria-build (set ALEXANDRIA_BUILD_DIR to change it). Re-running is fine.
set -euo pipefail

SERVER="${1:-}"
SERVER="${SERVER%/}"
AUTH='__AUTH__'
VERSION='__VERSION__'
RELEASE='__RELEASE__'
PLATFORM='__PLATFORM__'
SOURCES=(__SOURCES__)
WORK="${ALEXANDRIA_BUILD_DIR:-$HOME/.alexandria-build}"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mStopped:\033[0m %s\n' "$*" >&2; exit 1; }

case "$SERVER" in http://*|https://*) ;; *) die "Run this with the server address after it, as This device shows it." ;; esac
case "$(uname -s)" in
  Darwin) KIND=macos ;;
  Linux) KIND=linux ;;
  *) die "This script builds the macOS and Linux apps only." ;;
esac
[ "$KIND" = "$PLATFORM" ] || die "This build link is for $PLATFORM, but this computer runs $KIND. Open This device on this computer and copy the command again."
[ "$KIND" != linux ] || [ "$(uname -m)" = x86_64 ] || die "The Linux build is for x86_64 computers only."

mkdir -p "$WORK"
OUT="$WORK/out"
INSTALLED="$WORK/installed-version"

# ---- install a finished build here, over the old app (also removes the old build files) ----
install_here() {
  local build="$1"
  say "Installing on this computer"
  if [ "$KIND" = macos ]; then
    local target app parent mnt
    target="$(mdfind "kMDItemCFBundleIdentifier == 'app.alexandria.desktop'" 2>/dev/null | grep -v "^$WORK" | grep -v '/Volumes/' | grep -v '/.Trash/' | grep '\.app$' | head -n 1 || true)"
    [ -n "$target" ] || target="/Applications/Alexandria.app"
    osascript -e 'tell application id "app.alexandria.desktop" to quit' >/dev/null 2>&1 || true
    sleep 2
    mnt="$WORK/mnt"
    hdiutil detach -quiet "$mnt" >/dev/null 2>&1 || true
    mkdir -p "$mnt"
    hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$build" >/dev/null
    app="$(ls -d "$mnt"/*.app | head -n 1)"
    parent="$(dirname "$target")"
    if ditto "$app" "$parent/.Alexandria-update.app" 2>/dev/null; then
      rm -rf "$parent/.Alexandria-old.app"
      [ -d "$target" ] && mv "$target" "$parent/.Alexandria-old.app"
      mv "$parent/.Alexandria-update.app" "$target"
      rm -rf "$parent/.Alexandria-old.app"
      # Built here or fetched with curl, so macOS has no quarantine on it; clear it anyway.
      xattr -dr com.apple.quarantine "$target" >/dev/null 2>&1 || true
      hdiutil detach -quiet "$mnt" || true
      echo "Installed to $target (the old version is gone)"
      printf '%s\n' "$VERSION" > "$INSTALLED"
      rm -rf "$OUT"
      open "$target"
    else
      hdiutil detach -quiet "$mnt" || true
      open "$build"
      echo "No write access to $parent: the disk image opened, drag Alexandria into Applications."
    fi
  else
    rm -rf "$OUT/unpacked" && mkdir -p "$OUT/unpacked"
    tar -xzf "$build" -C "$OUT/unpacked"
    pkill -x alexandria >/dev/null 2>&1 && sleep 1 || true
    sh "$(ls "$OUT"/unpacked/*/install.sh | head -n 1)"
    printf '%s\n' "$VERSION" > "$INSTALLED"
    rm -rf "$OUT"
    (nohup "$HOME/.local/bin/alexandria" >/dev/null 2>&1 &) || true
  fi
  say "Done: Alexandria $VERSION"
}

# ---- the updater file: is there anything to do, and does the server already have it? ----
case "$AUTH" in k=*)
  say "Checking $SERVER for a newer Alexandria"
  info="$(curl -fsS "$SERVER/api/apps/source/latest?$AUTH")" || die "The server did not answer, or this updater was removed. Get a new one from This device."
  FILE="" SHA="" URL=""
  while IFS='=' read -r name value; do
    case "$name" in VERSION) VERSION="$value" ;; FILE) FILE="$value" ;; SHA) SHA="$value" ;; URL) URL="$value" ;; esac
  done <<< "$info"
  have=""
  if [ "$KIND" = macos ]; then
    app="$(mdfind "kMDItemCFBundleIdentifier == 'app.alexandria.desktop'" 2>/dev/null | grep -v '/Volumes/' | grep -v '/.Trash/' | grep '\.app$' | head -n 1 || true)"
    [ -z "$app" ] || have="$(defaults read "$app/Contents/Info" CFBundleShortVersionString 2>/dev/null || true)"
  elif [ -x "$HOME/.local/bin/alexandria" ] && [ -f "$INSTALLED" ]; then
    have="$(cat "$INSTALLED")"
  fi
  if [ "$have" = "$VERSION" ] && [ "${ALEXANDRIA_FORCE:-}" != 1 ]; then
    say "You already have Alexandria $VERSION. Nothing to do."
    exit 0
  fi
  if [ -n "$FILE" ]; then
    say "Downloading Alexandria $VERSION from $SERVER"
    rm -rf "$OUT" && mkdir -p "$OUT"
    curl -fSL --progress-bar -o "$OUT/$FILE" "$SERVER$URL" || die "The download did not work. Try again."
    got="$( (shasum -a 256 "$OUT/$FILE" 2>/dev/null || sha256sum "$OUT/$FILE") | awk '{print $1}')"
    [ "$got" = "$SHA" ] || die "The download does not match the server's checksum; nothing was installed."
    install_here "$OUT/$FILE"
    exit 0
  fi
  echo "The server has no $KIND build of $VERSION yet: building it here, then sharing it."
;; esac

say "Building Alexandria $VERSION ($RELEASE) for $KIND"

# ---- tools ----
if [ "$KIND" = macos ]; then
  if ! xcode-select -p >/dev/null 2>&1; then
    xcode-select --install >/dev/null 2>&1 || true
    die "macOS needs its Command Line Tools first. Click Install in the window that opened, wait for it to finish, then run the same command again."
  fi
else
  command -v pkg-config >/dev/null 2>&1 && pkg-config --exists webkit2gtk-4.1 \
    || die "Linux needs WebKitGTK to build. On Ubuntu/Debian: sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev cmake clang libclang-dev"
fi
# CMake builds the app's own speech engine (whisper.cpp). macOS has none: a private copy, checked.
CMAKE_V=3.31.6
CMAKE_SHA=330b9514f5112e5ed4fb08b8b05803b776fd9b539a6ae12927d14dcc0ee2ba8d
if ! command -v cmake >/dev/null 2>&1; then
  if [ "$KIND" = macos ]; then
    if [ ! -x "$WORK/cmake/CMake.app/Contents/bin/cmake" ]; then
      say "Downloading CMake $CMAKE_V (kept in $WORK/cmake)"
      curl -fSL --progress-bar -o "$WORK/cmake.tar.gz" "https://github.com/Kitware/CMake/releases/download/v$CMAKE_V/cmake-$CMAKE_V-macos-universal.tar.gz"
      [ "$(shasum -a 256 "$WORK/cmake.tar.gz" | awk '{print $1}')" = "$CMAKE_SHA" ] || die "The CMake download does not match its checksum."
      rm -rf "$WORK/cmake" && mkdir -p "$WORK/cmake"
      tar -xzf "$WORK/cmake.tar.gz" -C "$WORK/cmake" --strip-components=1 && rm -f "$WORK/cmake.tar.gz"
    fi
    export PATH="$WORK/cmake/CMake.app/Contents/bin:$PATH"
  else
    die "cmake is missing (sudo apt install cmake)."
  fi
fi

# Rust (rustup, in ~/.cargo).
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
if ! command -v cargo >/dev/null 2>&1; then
  say "Installing Rust (rustup, in ~/.cargo)"
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
  . "$HOME/.cargo/env"
fi
if [ "$KIND" = macos ]; then
  say "Adding the Apple Silicon and Intel targets (one app for both)"
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
fi

# Node 22 or newer (a private copy in the build folder when the computer has none).
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 22 ]; }
if ! node_ok && [ -x "$WORK/node/bin/node" ]; then export PATH="$WORK/node/bin:$PATH"; fi
if ! node_ok; then
  say "Downloading Node 22 (kept in $WORK/node)"
  case "$KIND-$(uname -m)" in
    macos-arm64) n=darwin-arm64 ;; macos-x86_64) n=darwin-x64 ;; linux-x86_64) n=linux-x64 ;;
    *) die "No Node download for this computer: install Node 22 or newer, then run this again." ;;
  esac
  sums="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)"
  file="$(printf '%s\n' "$sums" | awk -v n="$n" '$2 ~ ("node-v[0-9.]+-" n "\\.tar\\.gz$") { print $2; exit }')"
  want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2 == f { print $1 }')"
  [ -n "$file" ] || die "Could not find Node 22 for $n on nodejs.org."
  curl -fSL --progress-bar -o "$WORK/node.tar.gz" "https://nodejs.org/dist/latest-v22.x/$file"
  got="$( (shasum -a 256 "$WORK/node.tar.gz" 2>/dev/null || sha256sum "$WORK/node.tar.gz") | awk '{print $1}')"
  [ "$got" = "$want" ] || die "The Node download does not match nodejs.org's checksum."
  rm -rf "$WORK/node" && mkdir -p "$WORK/node"
  tar -xzf "$WORK/node.tar.gz" -C "$WORK/node" --strip-components=1 && rm -f "$WORK/node.tar.gz"
  export PATH="$WORK/node/bin:$PATH"
fi

# ---- source ----
say "Downloading the source"
SRC="$WORK/src"
got=""
for url in "${SOURCES[@]}"; do
  rm -rf "$SRC.new" && mkdir -p "$SRC.new"
  if curl -fsSL "$url" | tar -xz -C "$SRC.new" --strip-components=1 2>/dev/null && [ -f "$SRC.new/desktop/package.json" ]; then got="$url"; break; fi
done
[ -n "$got" ] || die "Could not download the source (tried: ${SOURCES[*]})."
# Keep the Rust build cache from an earlier run: it makes the next build minutes, not tens of minutes.
if [ -d "$SRC/desktop/src-tauri/target" ]; then mv "$SRC/desktop/src-tauri/target" "$SRC.new/desktop/src-tauri/target"; fi
rm -rf "$SRC" && mv "$SRC.new" "$SRC"
echo "from $got"

# The server's version, so the apps can tell this build is newer than theirs.
cd "$SRC"
printf '%s\n' "$VERSION" > VERSION
printf '%s\n' "$RELEASE" > RELEASE_NAME
node -e "const f='desktop/src-tauri/tauri.conf.json',fs=require('fs'),c=JSON.parse(fs.readFileSync(f,'utf8'));c.version=process.argv[1];fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n')" "$VERSION"

# ---- build ----
say "Building (the first time takes a while: 10 to 30 minutes)"
cd "$SRC/desktop"
npm install --no-audit --no-fund
rm -rf "$OUT" && mkdir -p "$OUT"
if [ "$KIND" = macos ]; then
  # CI=true: skip arranging the disk image's window. That step drives Finder by AppleScript, which times out over SSH
  # or when Terminal may not control Finder, and the whole build fails with it. The script installs the app itself.
  CI=true npx tauri build --target universal-apple-darwin --bundles dmg
  dmg="$(ls src-tauri/target/universal-apple-darwin/release/bundle/dmg/*.dmg | head -n 1)"
  BUILD="$OUT/Alexandria-$RELEASE-$VERSION-macos-universal.dmg"
  cp "$dmg" "$BUILD"
else
  npx tauri build --no-bundle
  bash ../scripts/package-linux.sh "$OUT"
  BUILD="$(ls "$OUT"/Alexandria-*-linux-x86_64.tar.gz | head -n 1)"
fi
echo "built $BUILD"

# ---- give it to the server ----
say "Giving the build to $SERVER for the next person"
if answer="$(curl -fsS -T "$BUILD" -H 'Content-Type: application/octet-stream' "$SERVER/api/apps/source/upload/$(basename "$BUILD")?$AUTH")"; then
  case "$answer" in
    *'"pending":true'*) echo "Uploaded. It waits for an admin of the server to approve it, then others update from it." ;;
    *) echo "Uploaded. Others on $KIND now update from this build." ;;
  esac
else
  echo "The upload did not work (the server may have one already; a link lasts a few hours and works once). This computer still gets the app below."
fi

install_here "$BUILD"
