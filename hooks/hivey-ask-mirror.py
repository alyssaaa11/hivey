#!/usr/bin/env python3
"""hivey ask mirror: a Claude Code hook that shows an agent's open question in the hivey app.

Claude Code often writes an AskUserQuestion call to its session log only once it is answered,
so the app's rich chat (which reads that log) can't show a question while it waits in the terminal.
Registered on PreToolUse for AskUserQuestion, this hook writes the question to
~/.hivey/questions/<session log name>.json; on PostToolUse, PostToolUseFailure, UserPromptSubmit
and Stop it removes that file again (the app also hides it once the log has the answer).
Costs no tokens and never blocks the agent: any problem just means no file. Standard library only.
"""
import json
import os
import sys
import time
from pathlib import Path

CLEARS = {"PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop"}


def questions_dir():
    return Path.home() / ".hivey" / "questions"


def log_name(event):
    """The session log's file stem: the app knows a chat by it (its session id can differ)."""
    path = event.get("transcript_path")
    stem = Path(path).stem if isinstance(path, str) and path else event.get("session_id")
    if not isinstance(stem, str) or not stem or "/" in stem or stem.startswith("."):
        return None
    return stem


def handle(event):
    name = log_name(event)
    if not name:
        return
    path = questions_dir() / f"{name}.json"
    kind = event.get("hook_event_name")
    if kind == "PreToolUse" and event.get("tool_name") == "AskUserQuestion":
        tool_input = event.get("tool_input") or {}
        questions = tool_input.get("questions")
        if not isinstance(questions, list) or not questions:
            return
        record = {
            "session": name,
            "tool_use_id": event.get("tool_use_id"),
            "questions": questions,
            "cwd": event.get("cwd"),
            "ts": time.time(),
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(record))
        os.replace(tmp, path)
    elif kind in CLEARS:
        if kind.startswith("PostToolUse") and event.get("tool_name") != "AskUserQuestion":
            return
        path.unlink(missing_ok=True)


def main():
    try:
        handle(json.load(sys.stdin))
    except Exception:  # never block or disturb the agent
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
