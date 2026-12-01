#!/bin/bash
# Smoke test for the hivey app's ChatGPT chats: makes the same driver calls the app does
# (src-tauri/src/lib.rs chatgpt_send) against the ChatGPT desktop app on this Mac.
#   1. a new Chat-mode chat with a prompt (`ask --mode chat --file`), reply checked
#   2. a follow-up in the same chat (`send --file`), reply checked
#   3. the answer's HTML read over the debug port (what the app shows), then the app given back
# Usage: superapp/scripts/chatgpt-smoke.sh   (exit 0: all passed). Sends two tiny prompts to ChatGPT.
set -u
DRIVER="$HOME/.claude/skills/chatgpt/scripts/chatgpt.mjs"
HERE="$(cd "$(dirname "$0")" && pwd)"
export CHATGPT_LOCK_OWNER="superapp-smoke-$$" CHATGPT_LOCK_PID=$$
TMP="$(mktemp -d)"
trap 'node "$DRIVER" release >/dev/null 2>&1; rm -rf "$TMP"' EXIT
fail=0
step() { printf '%-44s' "$1"; }
pass() { echo "PASS ${1:-}"; }
bad() { echo "FAIL $1"; fail=1; }

step "driver present"
[ -f "$DRIVER" ] && pass || { bad "no $DRIVER"; exit 1; }
step "ChatGPT app reachable (debug port 9230)"
node "$DRIVER" status >/dev/null 2>"$TMP/err" && pass || { bad "$(tail -1 "$TMP/err")"; exit 1; }

nonce="$(date +%s)$RANDOM"
printf 'Reply with exactly this text and nothing else: HIVEY-OK-%s' "$nonce" >"$TMP/p1.md"
step "new chat + prompt + reply"
out="$(node "$DRIVER" ask --mode chat --file "$TMP/p1.md" 2>"$TMP/err")"; code=$?
while [ $code -eq 3 ]; do out="$(node "$DRIVER" wait 2>>"$TMP/err")"; code=$?; done
if [ $code -eq 0 ] && grep -q "HIVEY-OK-$nonce" <<<"$out"; then pass; else bad "exit $code: ${out:0:120} $(tail -2 "$TMP/err" | tr '\n' ' ')"; fi

printf 'Now reply with exactly this text and nothing else: HIVEY-OK2-%s' "$nonce" >"$TMP/p2.md"
step "follow-up in the same chat + reply"
out="$(node "$DRIVER" send --file "$TMP/p2.md" 2>"$TMP/err")"; code=$?
while [ $code -eq 3 ]; do out="$(node "$DRIVER" wait 2>>"$TMP/err")"; code=$?; done
if [ $code -eq 0 ] && grep -q "HIVEY-OK2-$nonce" <<<"$out"; then pass; else bad "exit $code: ${out:0:120} $(tail -2 "$TMP/err" | tr '\n' ' ')"; fi

step "answer HTML readable (what the app shows)"
html="$(node "$HERE/cg-html.mjs" 2>/dev/null)"
grep -q "HIVEY-OK2-$nonce" <<<"$html" && pass || bad "no answer HTML"

[ $fail -eq 0 ] && echo "all passed" || echo "some checks failed"
exit $fail
