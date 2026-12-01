#!/usr/bin/env bash
# Update hivey from source. `hivey update` runs this script.
#
#   hivey update                  get the latest hivey (origin/main), build, install
#                                 ~/.local/bin/hivey, refresh the hivey skills and live-hand-off
#                                 running sessions (agents keep running), and rebuild the desktop app
#                                 (~/Applications/hivey.app) when its code changed. No tests, no questions:
#                                 it prints "hivey updated: <old> → <new>". It doesn't migrate:
#                                 run `hivey migrate` after it (`--dry-run` to preview).
#                                 HIVEY_UPDATE_MIGRATE=1 migrates in the same run.
#   hivey update --check          maintainer: also merge new herdr commits (on branch sync-herdr),
#                                 reapply the hivey renames and user-facing rebrand, build,
#                                 regenerate THIRD_PARTY_LICENSES.md, test, smoke-test in a throwaway
#                                 session, then ask before merging into main + push + install.
#   hivey update --check --yes    same, without the question.
#
# --check stops on a merge conflict on branch sync-herdr: fix the files, `git commit`, then run
# `hivey update --check` again and it continues from there.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BRANCH=sync-herdr
BIN="$HOME/.local/bin/hivey"
NEWBIN="$ROOT/target/release/hivey"
HANDOFF="$ROOT/skills/hivey/scripts/handoff.py"
YES=0
CHECK=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK=1 ;;
    --yes|-y) YES=1 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $arg (hivey update [--check [--yes]])"; exit 2 ;;
  esac
done

say() { printf '\n== %s\n' "$*"; }
. scripts/ensure-rust-toolchain.sh
# "hivey 0.9.3 (fc6681b0)": the installed binary's version plus the commit it was built from.
INSTALLED_FILE="$HOME/.local/state/hivey/installed-commit"
installed() {
  local version commit
  version=$("$BIN" --version 2>/dev/null || echo "hivey ?")
  commit=$(cat "$INSTALLED_FILE" 2>/dev/null || echo "?")
  echo "$version ($commit)"
}
install_and_handoff() {
  local quiet=$1
  # cp over the running binary reuses its inode and macOS then SIGKILLs every new exec.
  cp "$NEWBIN" "$BIN.new" && mv -f "$BIN.new" "$BIN"
  mkdir -p "$(dirname "$INSTALLED_FILE")"
  git rev-parse --short HEAD >"$INSTALLED_FILE"
  # The hivey skills only. What older versions left behind (old hivey-wiki-* commands,
  # ~/.codex/skills copies, plugins, hooks, the brief) is `hivey migrate`, run by the user after
  # the update (or here with HIVEY_UPDATE_MIGRATE=1).
  [ "$quiet" = 1 ] && echo "  refreshing the hivey skills…"
  if [ "${HIVEY_UPDATE_MIGRATE:-0}" = 1 ]; then
    "$BIN" migrate | grep -v "up to date" | grep -v "already" || true
  else
    "$BIN" skill install --no-migrate | grep -v "up to date" || true
  fi
  # Claude Code in the checkout: the AGENTS.md digest, its skills and rules, kept current.
  bash "$ROOT/scripts/claude-code-setup.sh" || echo "  could not refresh the Claude Code digest (bash scripts/claude-code-setup.sh)"
  # Asked once, the first update that has it: nightly agent monitoring (silent without a terminal).
  "$BIN" agent-map schedule offer || true
  # hivey: the desktop app (~/Applications/hivey.app), rebuilt only when its code changed.
  bash "$ROOT/scripts/build-app.sh" || true
  local sessions
  sessions=$("$BIN" session list 2>/dev/null | awk '$2 == "running" {print $1}')
  [ "$quiet" = 1 ] && [ -n "$sessions" ] && echo "  handing off running sessions (agents keep running)…"
  for session in $sessions; do
    if [ "$quiet" = 1 ]; then
      python3 "$HANDOFF" "$session" >/dev/null 2>&1 || echo "  $session: handoff failed (reattach or restart it)"
    else
      printf '%s: ' "$session"
      python3 "$HANDOFF" "$session" | tail -1
    fi
  done
  [ -z "$sessions" ] || echo "running sessions now use it: $(echo $sessions | tr ' ' ',' | sed 's/,/, /g') (reattach open windows: ⌥Q, then hivey)"
}

migrate_hint() {
  [ "${HIVEY_UPDATE_MIGRATE:-0}" = 1 ] && return
  echo "next: hivey migrate (old copies, plugins, hooks, brief; preview with hivey migrate --dry-run)"
}

# ---------------------------------------------------------------------------------------------
# hivey update: the latest hivey, no checks, no questions
# ---------------------------------------------------------------------------------------------
if [ "$CHECK" = 0 ]; then
  if [ "$(git branch --show-current)" != main ] || [ -n "$(git status --porcelain)" ]; then
    echo "hivey update: the hivey repo ($ROOT) is not on a clean main branch."
    [ "$(git branch --show-current)" = main ] || echo "  on branch $(git branch --show-current): git switch main"
    if [ -n "$(git status --porcelain)" ]; then
      echo "  uncommitted changes:"
      git status --short | head -20 | sed 's/^/    /'
      echo "  your work to keep: commit it (git add -A && git commit -m \"…\"), then hivey update"
      if git status --porcelain AGENTS.md CLAUDE.md | grep -q .; then
        echo "  AGENTS.md changed: local additions belong in EXTRA_AGENTS.md (git ignores it)"
      fi
      echo "  or set it aside:   git stash -u && hivey update && git stash pop"
    fi
    exit 1
  fi
  BEFORE=$(installed)
  OLD_HEAD=$(git rev-parse HEAD)
  echo "checking for a new hivey…"
  git fetch -q origin
  if ! git merge -q --ff-only origin/main 2>/dev/null; then
    echo "hivey update: local main and origin/main have diverged; sort it out in $ROOT (git pull --rebase)"
    exit 1
  fi
  if [ "$(git rev-parse HEAD)" = "$OLD_HEAD" ] && [ "$(git rev-parse --short HEAD)" = "$(cat "$INSTALLED_FILE" 2>/dev/null)" ] \
     && cmp -s "$NEWBIN" "$BIN"; then
    echo "hivey is up to date: $BEFORE"
    bash "$ROOT/scripts/build-app.sh" || true  # hivey: a missing or older desktop app is still built
    exit 0
  fi
  NEW_COMMITS=$(git rev-list --count "$OLD_HEAD..HEAD")
  if [ "$NEW_COMMITS" = 0 ]; then echo "updating hivey: reinstalling this version"; else echo "updating hivey: $NEW_COMMITS new commit(s)"; fi
  echo "  checking the Rust toolchain…"
  ensure_rust_toolchain || { echo "hivey update: Rust is not ready (see above)"; exit 1; }
  BUILD_LOG="${TMPDIR:-/tmp}"; BUILD_LOG="${BUILD_LOG%/}/hivey-update-build.log"
  echo "  building hivey from source (about a minute; several the first time)…"
  BUILD_START=$SECONDS
  if ! cargo build --release -q >"$BUILD_LOG" 2>&1; then
    grep -E -A5 "^error" "$BUILD_LOG" | head -30
    echo "hivey update: build failed, hivey was not changed (full log: $BUILD_LOG)"
    exit 1
  fi
  echo "  built in $((SECONDS - BUILD_START))s; installing ${BIN}…"
  install_and_handoff 1
  # Users who ran `hivey swarm setup` get new Option keys (e.g. ⌥P); the pet is rebuilt when
  # its code changed.
  if grep -q "# hivey: swarm keybindings" "$HOME/.config/hivey/config.toml" 2>/dev/null; then
    "$BIN" swarm setup >/dev/null 2>&1 || true
  fi
  echo "  refreshing the pet…"
  "$BIN" pet refresh || true
  echo "hivey updated: $BEFORE → $(installed)"
  if [ "$(git rev-parse HEAD)" != "$OLD_HEAD" ]; then
    git log --oneline --no-decorate "$OLD_HEAD..HEAD" | head -15 | sed 's/^/  /'
  fi
  migrate_hint
  exit 0
fi

# ---------------------------------------------------------------------------------------------
# hivey update --check: maintainer flow (merge herdr, test, ask, publish, install)
# ---------------------------------------------------------------------------------------------
# Known failures that also fail on main before any merge (local agent-detection override and
# live-handoff test setup on this machine); anything else failing stops the update.
KNOWN='test(server_reload_agent_manifests_reports_runtime_override) | test(agent_explain_evaluates_with_server_manifest_cache) | test(/^live_handoff_(ignores_leaked_default|preserves_client_socket_env|preserves_installed_plugins|preserves_http_servers|preserves_named_session)/)'

if [ -e .git/MERGE_HEAD ]; then
  echo "a merge is in progress: fix the conflicts, git add … && git commit, then run hivey update --check again"
  git diff --name-only --diff-filter=U
  exit 1
fi
[ -z "$(git status --porcelain)" ] || { echo "the hivey repo ($ROOT) has uncommitted changes:"; git status --short; exit 1; }

BEFORE=$(installed)
say "fetch"
git fetch -q origin
git fetch -q upstream
CURRENT=$(git branch --show-current)
FORK_NEW=$(git rev-list --count main..origin/main)
HERDR_NEW=$(git rev-list --count HEAD..upstream/master)
echo "fork (origin/main): $FORK_NEW new commit(s)"
echo "herdr (upstream):   $HERDR_NEW new commit(s)"
[ "$HERDR_NEW" = 0 ] || git log --oneline HEAD..upstream/master | sed 's/^/  /'

if [ "$CURRENT" = main ]; then
  if [ "$FORK_NEW" != 0 ]; then
    say "pull the fork"
    git merge --ff-only origin/main
  fi
  if [ "$HERDR_NEW" != 0 ]; then
    git switch -q -c "$BRANCH" 2>/dev/null || git switch -q "$BRANCH"
  fi
elif [ "$CURRENT" != "$BRANCH" ]; then
  echo "on branch $CURRENT: switch to main (or $BRANCH to continue an update) first"; exit 1
fi

if [ "$(git branch --show-current)" = "$BRANCH" ] && [ "$(git rev-list --count HEAD..upstream/master)" != 0 ]; then
  say "merge herdr"
  if ! git merge --no-edit upstream/master; then
    echo
    echo "Conflicts in:"; git diff --name-only --diff-filter=U
    echo "Keep herdr's change and put the hivey part back on top, then: git add … && git commit && hivey update --check"
    exit 1
  fi
fi

say "reapply hivey renames"
python3 scripts/hivey_hooks.py >/dev/null
# User-facing text: new herdr help/usage/messages say hivey too (see the script for what stays herdr).
python3 scripts/hivey_rebrand.py
if [ -n "$(git status --porcelain)" ]; then
  git commit -qam "fix: reapply hivey renames after herdr merge"
fi

say "build"
ensure_rust_toolchain || { echo "hivey update: Rust is not ready (see above)"; exit 1; }
cargo build --release 2>&1 | grep -vE "external contributor policy" | tail -2

# After the build: the libghostty-vt Zig packages are fetched by then.
say "third-party licenses"
python3 scripts/third_party_licenses.py
if [ -n "$(git status --porcelain THIRD_PARTY_LICENSES.md)" ]; then
  git commit -q -m "chore: regenerate THIRD_PARTY_LICENSES.md" THIRD_PARTY_LICENSES.md
  echo "dependencies changed: THIRD_PARTY_LICENSES.md updated"
fi
UNPUSHED=$(git rev-list --count origin/main..HEAD)
if cmp -s "$NEWBIN" "$BIN" && [ "$UNPUSHED" = 0 ]; then
  say "hivey is up to date: $BEFORE"
  if [ "$(git branch --show-current)" = "$BRANCH" ]; then git switch -q main && git branch -d "$BRANCH" >/dev/null; fi
  exit 0
fi

say "test"
if cargo nextest --version >/dev/null 2>&1; then
  if OUT=$(cargo nextest run --release --no-fail-fast -E "not ($KNOWN)" 2>&1); then STATUS=0; else STATUS=1; fi
  echo "$OUT" | grep -E "Summary|FAIL \[" | sort -u || true
else
  # Plain `cargo test` in parallel is flaky here (shared state); the swarm tests run serially.
  if OUT=$(cargo test --release swarm -- --test-threads=1 2>&1); then STATUS=0; else STATUS=1; fi
  echo "$OUT" | grep -E "^test result: ok. [1-9]|FAILED" || true
fi
[ "$STATUS" = 0 ] || { echo "tests failed: nothing was installed"; exit 1; }

say "smoke test in a throwaway session"
SESSION="update-test-$$"
"$NEWBIN" --session "$SESSION" server >"/tmp/hivey-$SESSION.log" 2>&1 &
sleep 4
"$NEWBIN" --version
"$NEWBIN" --session "$SESSION" swarm directory >/dev/null && echo "server answers"
"$NEWBIN" session stop "$SESSION" >/dev/null && "$NEWBIN" session delete "$SESSION" >/dev/null

if [ "$YES" != 1 ]; then
  RUNNING=$("$BIN" session list 2>/dev/null | awk '$2 == "running" {print $1}' | tr '\n' ' ')
  echo
  echo "Ready. Next: $( [ "$(git branch --show-current)" = "$BRANCH" ] && echo "merge into main, " )push to origin,"
  echo "install $BIN and hand off running sessions: ${RUNNING:-none} (agents keep running)."
  if [ ! -t 0 ]; then echo "not interactive: rerun with --check --yes"; exit 1; fi
  read -r -p "Go ahead? [Y/n] " answer
  case "$answer" in n|N|no|No) echo "stopped; run hivey update --check again to continue"; exit 0 ;; esac
fi

if [ "$(git branch --show-current)" = "$BRANCH" ]; then
  say "merge into main"
  git switch -q main
  git merge --ff-only "$BRANCH" || git merge --no-edit "$BRANCH"
  git branch -d "$BRANCH" >/dev/null
fi
if [ "$(git rev-list --count origin/main..main)" != 0 ]; then
  say "push"
  git push -q origin main && echo "pushed to origin/main"
fi

say "install"
install_and_handoff 0
say "hivey updated: $BEFORE → $(installed)"
migrate_hint
