#!/usr/bin/env bash
# hivey: build the hivey desktop app (superapp/) and install it as ~/Applications/hivey.app.
# `hivey update` runs it after installing hivey; it only rebuilds when the app's code changed
# since the last build (or the app is missing). The app carries the hivey version it was built with.
#
#   bash scripts/build-app.sh            build if needed, install, print one line
#   bash scripts/build-app.sh --force    build even when nothing changed
#
# Needs macOS, Node (pnpm, or npx to fetch it) and Rust. Without them it says so and exits 0:
# hivey itself works without the app.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_SRC="$ROOT/superapp"
DEST="$HOME/Applications/hivey.app"
STATE="$HOME/.local/state/hivey/app-built"
LOG="${TMPDIR:-/tmp}"; LOG="${LOG%/}/hivey-app-build.log"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

[ "$(uname -s)" = Darwin ] || exit 0
[ -d "$APP_SRC" ] || exit 0

# The app's code as git sees it: a new build only when this changes (or the app was removed).
TREE=$(git -C "$ROOT" rev-parse HEAD:superapp 2>/dev/null || echo unknown)
if [ "$FORCE" = 0 ] && [ -d "$DEST" ] && [ "$(cat "$STATE" 2>/dev/null)" = "$TREE" ]; then
  exit 0
fi

if command -v pnpm >/dev/null 2>&1; then
  PNPM=(pnpm)
elif command -v npx >/dev/null 2>&1; then
  PNPM=(npx -y pnpm@10)
else
  echo "  the hivey app needs Node to build (https://nodejs.org); skipped"
  exit 0
fi
command -v cargo >/dev/null 2>&1 || { echo "  the hivey app needs Rust to build; skipped"; exit 0; }

VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/Cargo.toml" | head -1)
echo "  building the hivey app $VERSION (a minute or two; longer the first time)…"
START=$SECONDS
cd "$APP_SRC" || exit 0
if ! { "${PNPM[@]}" install --frozen-lockfile && \
       "${PNPM[@]}" tauri build --bundles app --config "{\"version\":\"$VERSION\"}"; } >"$LOG" 2>&1; then
  grep -E -i -A4 "^error|ERR_" "$LOG" | head -20
  echo "  the hivey app did not build; the old one stays (full log: $LOG)"
  exit 0
fi
BUILT="$APP_SRC/src-tauri/target/release/bundle/macos/hivey.app"
[ -d "$BUILT" ] || { echo "  the hivey app build left no $BUILT (log: $LOG)"; exit 0; }

# Copy next to the old one, then swap: a running app keeps its files until it restarts.
mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST.new"
ditto "$BUILT" "$DEST.new" && rm -rf "$DEST" && mv "$DEST.new" "$DEST" || {
  echo "  could not install the hivey app to $DEST"; exit 0; }
# The build's own copy would show up as a second hivey in Launchpad and Spotlight; the next build makes it again.
rm -rf "$BUILT"
mkdir -p "$(dirname "$STATE")"
echo "$TREE" >"$STATE"
echo "  hivey app $VERSION installed in $((SECONDS - START))s: $DEST (restart it if it is open)"
