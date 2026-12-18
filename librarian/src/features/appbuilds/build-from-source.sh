#!/usr/bin/env bash
# Alexandria: build the app for this computer from source, install it here, and give the
# finished build to the server, so the next person on this kind of computer just updates.
#
# The server hands this out with a one-time build link filled in (features/appbuilds), as:
#   curl -fsSL '<server>/api/apps/source/build.sh?t=<ticket>' | bash -s -- '<server>'
#
# It needs: macOS with the Xcode Command Line Tools, or Linux with WebKitGTK 4.1 headers. Rust
# and Node are installed under your home folder if they are missing (nothing needs sudo).
# Work happens in ~/.alexandria-build (set ALEXANDRIA_BUILD_DIR to change it). Re-running is fine.
set -euo pipefail

SERVER="${1:-}"
SERVER="${SERVER%/}"
TICKET='__TICKET__'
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

say "Building Alexandria $VERSION ($RELEASE) for $KIND"
mkdir -p "$WORK"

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
command -v cmake >/dev/null 2>&1 || [ "$KIND" = macos ] || die "cmake is missing (sudo apt install cmake)."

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
OUT="$WORK/out"
rm -rf "$OUT" && mkdir -p "$OUT"
if [ "$KIND" = macos ]; then
  npx tauri build --target universal-apple-darwin --bundles dmg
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
if answer="$(curl -fsS -T "$BUILD" -H 'Content-Type: application/octet-stream' "$SERVER/api/apps/source/upload/$(basename "$BUILD")?t=$TICKET")"; then
  case "$answer" in
    *'"pending":true'*) echo "Uploaded. It waits for an admin of the server to approve it, then others update from it." ;;
    *) echo "Uploaded. Others on $KIND now update from this build." ;;
  esac
else
  echo "The upload did not work (the link lasts a few hours and works once). This computer still gets the app below."
fi

# ---- install it here ----
say "Installing on this computer"
if [ "$KIND" = macos ]; then
  target="$(mdfind "kMDItemCFBundleIdentifier == 'app.alexandria.desktop'" 2>/dev/null | grep -v "^$WORK" | grep '\.app$' | head -n 1 || true)"
  [ -n "$target" ] || target="/Applications/Alexandria.app"
  osascript -e 'tell application id "app.alexandria.desktop" to quit' >/dev/null 2>&1 || true
  sleep 2
  mnt="$WORK/mnt"
  mkdir -p "$mnt"
  hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$BUILD" >/dev/null
  app="$(ls -d "$mnt"/*.app | head -n 1)"
  parent="$(dirname "$target")"
  if ditto "$app" "$parent/.Alexandria-update.app" 2>/dev/null; then
    rm -rf "$parent/.Alexandria-old.app"
    [ -d "$target" ] && mv "$target" "$parent/.Alexandria-old.app"
    mv "$parent/.Alexandria-update.app" "$target"
    rm -rf "$parent/.Alexandria-old.app"
    hdiutil detach -quiet "$mnt" || true
    echo "Installed to $target"
    open "$target"
  else
    hdiutil detach -quiet "$mnt" || true
    open "$BUILD"
    echo "No write access to $parent: the disk image opened, drag Alexandria into Applications."
  fi
else
  rm -rf "$OUT/unpacked" && mkdir -p "$OUT/unpacked"
  tar -xzf "$BUILD" -C "$OUT/unpacked"
  sh "$(ls "$OUT"/unpacked/*/install.sh | head -n 1)"
  pkill -x alexandria >/dev/null 2>&1 && sleep 1 || true
  (nohup "$HOME/.local/bin/alexandria" >/dev/null 2>&1 &) || true
fi
say "Done: Alexandria $VERSION"
