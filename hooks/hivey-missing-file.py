#!/usr/bin/env python3
"""PostToolUseFailure hook (installed by `hivey migrate`): when an agent hits "file does not exist"
(Read) or "No such file or directory" / "no matches found" (Bash), tell it what is actually in the nearest existing folder,
so it picks the real name on the next try instead of guessing again.

Only folder and file NAMES are shown (never contents), at most 40, with token-like pieces replaced by [hidden]; folders
that hold keys or credentials are never listed. It never blocks anything: any problem inside the hook, or any other
failure, and it exits 0 with no output. Standard library only.
"""
import json
import os
import re
import sys

LIMIT = 40
BASH_MISS = re.compile(r"(?m)^(?:[\w.\-/]+: )?(?:cannot access '?)?([^\n:']+?)'?: No such file or directory$")
GLOB_MISS = re.compile(r"no matches found: (\S+)")
# Token-like pieces (API keys, long hex/base64, key=value) are replaced before anything is shown.
SECRET = re.compile(r"(?i)(sk-[\w-]{8,}|gh[pousr]_\w{8,}|xox[abpr]-[\w-]{8,}|AKIA[0-9A-Z]{12,}|es_[\w-]{8,}"
                    r"|(?:key|token|secret|password|passwd|pwd)[=:][^\s,/]+|[A-Za-z0-9+_-]{32,})")


RANDOM = re.compile(r"[A-Za-z0-9+_=-]{16,}")
SENSITIVE_DIR = re.compile(r"(?i)(^|/)(\.ssh|\.gnupg|\.aws|\.config/gh|\.envsave|[^/]*(secret|credential|password|token|keys?)[^/]*)(/|$)")


def looks_random(piece):
    return bool(re.search(r"[0-9]", piece) and re.search(r"[A-Za-z]", piece)
                and len(set(piece)) >= 10 and not re.fullmatch(r"\d{4}-\d{2}-\d{2}.*", piece))


def redact(text):
    text = SECRET.sub("[hidden]", text)
    return RANDOM.sub(lambda m: "[hidden]" if looks_random(m.group(0)) else m.group(0), text)


def missing_path(event):
    tool = event.get("tool_name")
    err = str(event.get("error") or "")
    data = event.get("tool_input") or {}
    if tool == "Read" and re.search(r"does not exist|no such file", err, re.I):
        return data.get("file_path")
    if tool == "Bash":
        m = BASH_MISS.search(err) or GLOB_MISS.search(err)
        if m and "://" not in m.group(1):  # a link that zsh read as a glob is not a file
            return m.group(1).strip()
    return None


def nearest_folder(path, cwd):
    p = os.path.expanduser(path)
    if not os.path.isabs(p):
        p = os.path.join(cwd or os.getcwd(), p)
    p = os.path.normpath(p)
    folder = os.path.dirname(p) if not os.path.isdir(p) else p
    while folder and not os.path.isdir(folder):
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent
    return folder, p


def listing(folder):
    names = sorted(n for n in os.listdir(folder) if not n.startswith("."))
    shown = [n + "/" if os.path.isdir(os.path.join(folder, n)) else n for n in names[:LIMIT]]
    more = len(names) - len(shown)
    return ", ".join(shown) + (f" … and {more} more" if more > 0 else ""), len(names)


def main():
    try:
        event = json.load(sys.stdin)
        path = missing_path(event)
        if not path:
            return 0
        found = nearest_folder(path, event.get("cwd"))
        if not found:
            return 0
        folder, full = found
        if SENSITIVE_DIR.search(folder) or SENSITIVE_DIR.search(full):
            return 0  # never list folders that hold keys or credentials
        names, count = listing(folder)
        where = "its folder" if os.path.dirname(full) == folder else "the nearest folder that exists"
        text = (f"Not there: {full}. {where.capitalize()}, {folder}, has: {names or '(empty)'}. "
                "Look, don't guess: pick the real name from this list (or search with find); if it isn't there, it was "
                "never made, so say so instead of trying more names.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUseFailure", "additionalContext": redact(text)}}))
    except Exception:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
