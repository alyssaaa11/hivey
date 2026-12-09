"""Local server for the agent map pages, so their Refresh button can rerun the scan.

`hivey agent-map open` starts it (once; later opens reuse it) and opens the pages from
http://127.0.0.1:<port>/latest/. It listens on 127.0.0.1 only, serves ~/.hivey/agent-map/reports, and
has these actions, answered only for the pages it serves (Origin check), so other web pages can't
trigger them:

  GET  /hv-jobs             the agent jobs pages for the fleet page's Jobs tab: a redirect to the latest
                            map (else stats, logs, sessions); with no report yet it starts the first build
                            (`agent_map.py open --no-open`) and answers a page that reloads until it is ready
  GET  /hv-evolve           the fleet page's Self-improve tab: starts the hivey-evolve page server if it isn't
                            running (it stops after an hour unused) and redirects to it
  GET  /hv-job-health       scheduled jobs whose latest run failed (non-zero exit) or needs a check (not
                            loaded, missed its run, errors in its log), from a jobs-only scan (~0.1 s, no
                            model), with each one's error lines and log tail: the Jobs tab's warnings
  GET  /hv-dashboard-status is each dashboard on the fleet page's 🖥 Dashboards tab up: {id: {ok, code | error,
                            ms, frame}}, checked in parallel from this Mac (dashboards.py; the list itself is in
                            fleet-settings.json, POST /hv-fleet-settings {"dashboards": [...]} replaces it; the
                            page never sees tokens, so an entry sent back without "token" keeps its saved one;
                            {"dashboard_token": "es_…"} sets the default token `"token": "default"` uses, write-only;
                            {"dashboard_folders": [...]} sets the ordered topic folders the list is grouped in)
  GET  /hv-dashboard-open?id=<id>  a redirect to that dashboard with its login token added (the frame's src)
  POST /hv-refresh          `agent_map.py refresh` (free: no model)
  GET  /hv-close-details    ✕ Close in an agent's Details window (the hivey app closes the window on it)
  GET  /fleet/              the agent fleet page (files in reports/fleet/; old /fleet/ links redirect here)
  POST /hv-fleet-refresh   `fleet.py run` in the background (the agent fleet, /fleet/)
  POST /hv-fleet-say       {"id"} an MP3 of the agent saying what it wants (local Kokoro voice, `tts`)
  POST /hv-fleet-action    {"action": "session", "session": "<name>"} shows a hivey session in a terminal (a
                            new one if none shows it; `hivey session attach` starts a stopped session),
                            {"action": "session-ensure", "session"} the same, but only when no terminal shows it,
                            {"id", "action": "read"} the bottom of its terminal (the chat window),
                            {"id", "action": "send", "text"} types a message into it and presses Enter,
                            {"id", "action": "approve" | "deny"} answers what it waits for (a permission
                            prompt: Enter / Esc; a question in its reply: a short typed yes or no),
                            {"action": "job-board"} starts hivey-job-creator's job board server,
                            {"id": "outside/<pid>", "action": "adopt"} moves a Claude Code session from a plain
                            terminal tab into the current hivey session (message: {"pane", "text"}),
                            {"action": "new-hv-session", "session": "<name>"} starts a new named session in a
                            new terminal (the fleet page's ＋ New session),
                            {"action": "delete-hv-session", "session": "<name>"} stops and deletes an
                            empty named session (no agents, no swarms),
                            {"action": "stop-session", "session": "<name>"} stops a non-default session (all
                            its agents) and closes its terminal windows, or
                            {"id": "wN:p1" | "<session>/wN:p1", "action": "focus" | "compact" | "clear"} for a desk on the
                            fleet page: focus opens the agent's terminal in hivey (and brings the
                            terminal app forward); compact/clear type /compact or /clear into an agent
                            that is not working; clean-claude-md runs `hivey claude-md clean <pane>` in
                            the background (Opus shortens its CLAUDE.md, then the agent restarts; log in
                            ~/.hivey/agent-map/claude-md-<pane>.log)

While a fleet page is open (it polls /fleet/fleet.json), a pass without the model runs every 10 seconds
(status, context, screens, the task log; no tokens, each desk keeps its last summary). The model (Haiku) only
runs when the page is opened or reloaded and on ⟳: a full pass that writes the page first, then the summaries.
The fleet page's ⏱ setting (POST /hv-fleet-settings {"every": "minute" | "5min" | "15min" | "1h" | "reload"}, saved in
~/.hivey/agent-map/fleet-settings.json) picks every 10 seconds ("minute", above), every 5 / 15 minutes or every hour (the same passes, less often)
or on reload only (no clock). POST /hv-fleet-refresh: {} (⟳) or {"load": true} (a page opens) a full pass with
the model; {"quick": true} (after an action) a pass without it.
It stops after 2 hours unused. Python standard library only.
"""
from __future__ import annotations

import http.server
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

STATE = Path.home() / ".hivey" / "agent-map"
TERM_DIR = STATE / "terminals"  # .command files for terminal windows when AppleScript is blocked
FLEET_SETTINGS = STATE / "fleet-settings.json"  # {"every": "minute" | ..., "ships": {"<session>": {"x", "z"}}}
EVERY_MODES = ("minute", "5min", "15min", "1h", "reload")
FULL_EVERY = {"minute": 300, "5min": 300, "15min": 900, "1h": 3600}  # seconds between full passes per mode
REPORTS = STATE / "reports"
INFO = STATE / "server.json"
SCRIPTS = Path(__file__).resolve().parent
PREFERRED_PORT = 42817  # unregistered and below macOS's temporary-port range, so no other app picks it
IDLE_SECONDS = 2 * 3600
PING = "/hv-ping"
LEGACY_PAGE = "/office"  # the fleet page's address before it was renamed; redirected to /fleet/
MARK = b"hivey-agent-map"


def code_stamp() -> str:
    """A short hash of the server's Python files: a `hivey update` that changes any of them changes it."""
    import hashlib
    h = hashlib.sha1()
    for f in sorted(SCRIPTS.glob("*.py")):
        try:
            h.update(f.name.encode() + f.read_bytes())
        except OSError:
            pass
    return h.hexdigest()[:10]


# `ensure` replaces a server whose version differs, and a running server restarts itself once its files change
# (bump the number when the server gains actions; the code hash catches every other change)
STAMP = code_stamp()
VERSION = b"fleet-21-" + STAMP.encode()
FLEET_EVERY = 300  # seconds between full fleet refreshes (every terminal re-summarized) while its page is open
FLEET_LIVE = 10  # seconds between live passes (status, context, screen, task log; no model, no tokens)
FLEET_WATCHED = 600  # the page counts as open for this long after its last poll
FLEET_JSON = REPORTS / "fleet" / "fleet.json"
PANE = re.compile(r"^[\w-]{1,24}:[\w-]{1,24}$")
TERMINAL_APPS = {"Apple_Terminal": "Terminal", "iTerm.app": "iTerm", "ghostty": "Ghostty",
                 "WezTerm": "WezTerm", "WarpTerminal": "Warp", "vscode": "Visual Studio Code"}


def hivey_bin() -> str | None:
    exe = os.environ.get("HIVEY_BIN")
    return exe if exe and os.path.isfile(exe) else shutil.which("hivey")


def fleet_settings() -> dict:
    try:
        got = json.loads(FLEET_SETTINGS.read_text())
        return got if isinstance(got, dict) else {}
    except (OSError, ValueError):
        return {}


def dashboards_public() -> list:
    import dashboards
    return dashboards.public(dashboards.load())


def dashboard_folders() -> list:
    import dashboards
    return dashboards.folders()


def has_default_token() -> bool:
    """Is there a default dashboard token (saved, or built in for this user)?"""
    import dashboards
    return bool(dashboards.default_token())


def clean_labels(labels: object) -> dict:
    """Session name → the name shown for it: valid session names, short one-line labels, at most 50."""
    out = {}
    for k, v in (labels.items() if isinstance(labels, dict) else []):
        if isinstance(k, str) and SESSION_NAME.match(k) and isinstance(v, str) and v.strip():
            out[k] = " ".join(v.split())[:40]
    return dict(list(out.items())[:50])


def clean_pinned(names: object) -> list:
    """The pinned session names: valid session names, no repeats, at most 12."""
    out = []
    for n in names if isinstance(names, list) else []:
        if isinstance(n, str) and SESSION_NAME.match(n) and n not in out:
            out.append(n)
    return out[:12]


def clean_spots(spots: object) -> dict:
    """{agent name: {w: "left"|"right", c, r}}: the wall cell you dragged each card to in the fleet room."""
    out = {}
    for name, p in (spots.items() if isinstance(spots, dict) else []):
        try:
            w, c, r = str(p["w"]), int(p["c"]), int(p["r"])
        except (TypeError, KeyError, ValueError):
            continue
        if w in ("left", "right") and 0 < c <= 40 and 0 < r <= 200 and 0 < len(str(name)) <= 120:
            out[str(name)] = {"w": w, "c": c, "r": r}
    return out


def clean_walls(walls: object) -> dict:
    """{agent name: "left"|"right"}: the wall you chose for an agent in the fleet room (💻 / 🔬 on its card)."""
    out = {}
    for name, w in (walls.items() if isinstance(walls, dict) else []):
        if w in ("left", "right") and 0 < len(str(name)) <= 120:
            out[str(name)] = w
    return dict(list(out.items())[:300])


def clean_favorites(names: object) -> list:
    """The agents you starred in the fleet room (⭐ on a card): agent names, no repeats, at most 100."""
    out = []
    for n in names if isinstance(names, list) else []:
        if isinstance(n, str) and 0 < len(n) <= 120 and n not in out:
            out.append(n)
    return out[:100]


def clean_wall_names(names: object) -> dict:
    """{"left"|"right": name}: what you renamed the room's walls to (double-click a wall's title)."""
    out = {}
    for w, v in (names.items() if isinstance(names, dict) else []):
        if w in ("left", "right") and isinstance(v, str) and v.strip():
            out[w] = " ".join(v.split())[:30]
    return out


def clean_ships(ships: object) -> dict:
    """{session: {x, z}} where you dragged each ship on the fleet page (bad entries dropped)."""
    out = {}
    for name, p in (ships.items() if isinstance(ships, dict) else []):
        try:
            x, z = float(p["x"]), float(p["z"])
        except (TypeError, KeyError, ValueError):
            continue
        if SESSION_NAME.match(str(name)) and abs(x) < 1e5 and abs(z) < 1e5:
            out[str(name)] = {"x": round(x, 2), "z": round(z, 2)}
    return out


def fleet_every() -> str:
    """The fleet page's refresh setting (every minute by default)."""
    try:
        mode = fleet_settings().get("every")
    except (OSError, ValueError, AttributeError):
        mode = None
    return mode if mode in EVERY_MODES else "minute"


def start_fleet_refresh(llm: bool = True, quick: bool = False) -> None:
    """fleet.py run in the background (it holds its own lock, so overlapping starts are dropped)."""
    cmd = [sys.executable, "-I", str(SCRIPTS / "fleet.py"), "run"] + ([] if llm else ["--no-llm"]) \
        + (["--quick"] if quick else [])
    with open(STATE / "fleet.log", "a") as fh:
        subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=fh, stderr=fh, start_new_session=True)


def request_fleet_refresh(port: int) -> None:
    req = urllib.request.Request(f"http://127.0.0.1:{port}/hv-fleet-refresh", data=b"{}", method="POST",
                                 headers={"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=3).read()
    except OSError:
        pass


def client_ttys(session: str | None = None, only: bool = False) -> list[str]:
    """ttys of running hivey clients (the TUI), newest first; those attached to `session` first
    (only: just those)."""
    out = subprocess.run(["ps", "-axo", "pid=,tty=,command="], capture_output=True, text=True, timeout=5).stdout
    found = []
    for line in out.splitlines():
        f = line.split(None, 2)
        if len(f) < 3 or f[1] in ("??", "-"):
            continue
        args = f[2].split()
        if os.path.basename(args[0]) == "hivey" and (len(args) == 1 or args[1] in ("attach", "--session", "-s")
                                                     or args[1:3] == ["session", "attach"]):
            named = (args[3] if args[1:3] == ["session", "attach"] and len(args) > 3 else None) \
                or next((args[i + 1] for i in range(len(args) - 1) if args[i] in ("--session", "-s")), None) \
                or next((a.split("=", 1)[1] for a in args if a.startswith("--session=")), None)
            mine = (named or "default") == (session or "default")
            found.append((mine, int(f[0]), "/dev/" + f[1]))
    return [tty for mine, _, tty in sorted(found, reverse=True) if mine or not only]


RAISE_TERMINAL = """
on run argv
  set wanted to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is wanted then
          set selected of t to true
          set index of w to 1
          activate
          return "ok"
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run
"""
RAISE_ITERM = """
on run argv
  set wanted to item 1 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is wanted then
            select w
            select t
            select s
            activate
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "missing"
end run
"""


# argv: the command, then optionally a Terminal profile ("settings set") name from ⚙ Terminal profiles
OPEN_TERMINAL = """
on run argv
  tell application "Terminal"
    activate
    set t to do script (item 1 of argv)
    if (count of argv) is 2 then
      try
        set current settings of t to settings set (item 2 of argv)
      end try
    end if
  end tell
end run
"""
OPEN_ITERM = """
on run argv
  tell application "iTerm"
    activate
    if (count of argv) is 2 then
      try
        create window with profile (item 2 of argv) command (item 1 of argv)
        return
      end try
    end if
    create window with default profile command (item 1 of argv)
  end tell
end run
"""
# argv: a tty, then a profile name: gives the hivey window already open on that tty this profile
PROFILE_TERMINAL = """
on run argv
  set wanted to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is wanted then
          try
            set current settings of t to settings set (item 2 of argv)
          end try
          return "ok"
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run
"""
# Light or plain built-in profiles that "each agent its own" skips (you can still pick them per agent).
AUTO_SKIP = {"Basic", "Man Page", "Novel", "Clear Light", "Silver Aerogel", "Solid Colors"}
_profiles_cache: tuple[float, list[str]] = (0.0, [])


def term_profiles() -> list[str]:
    """The profiles installed in Terminal (its Settings → Profiles), sorted; cached for a minute."""
    global _profiles_cache
    if time.time() - _profiles_cache[0] < 60 and _profiles_cache[1]:
        return _profiles_cache[1]
    names: list[str] = []
    try:  # Terminal's preferences, not Terminal itself (asking Terminal would open it)
        import plistlib
        p = subprocess.run(["defaults", "export", "com.apple.Terminal", "-"], capture_output=True, timeout=10)
        names = sorted(plistlib.loads(p.stdout).get("Window Settings", {}).keys(), key=str.lower)
    except (OSError, subprocess.SubprocessError, ValueError, AttributeError):
        pass
    _profiles_cache = (time.time(), names)
    return names


def term_profile_for(name: str) -> str | None:
    """The profile a terminal window for this agent (or hivey session) opens in: its own choice in
    term_profiles, else the ⚙ choice term_mode: "auto" (each agent its own, always the same one for the same
    name), "default" (the terminal's own: None) or one profile for all."""
    cur = fleet_settings()
    profiles = term_profiles()
    own = (cur.get("term_profiles") or {}).get(name)
    if own in profiles:
        return own
    mode = str(cur.get("term_mode") or "auto")
    if mode == "default" or not profiles:
        return None
    if mode != "auto":
        return mode if mode in profiles else None
    pool = [p for p in profiles if p not in AUTO_SKIP] or profiles
    import hashlib
    return pool[int(hashlib.md5(name.encode()).hexdigest(), 16) % len(pool)]


def profile_args(name: str) -> list[str]:
    p = term_profile_for(name)
    return [p] if p else []


def term_open_for(name: str) -> str:
    """How an agent's 🖥️ Terminal opens: "hivey" (its hivey session in a terminal, on the agent's pane: the
    window already showing that session, else a new one) or "attach" (only this agent, in a window of its
    own): its own choice in term_open, else term_open_mode (default "hivey")."""
    cur = fleet_settings()
    own = (cur.get("term_open") or {}).get(name)
    if own in ("attach", "hivey"):
        return own
    return "attach" if cur.get("term_open_mode") == "attach" else "hivey"


def term_settings(cur: dict) -> dict:
    """⚙ Terminal profiles for the pages: the mode, the installed profiles and each agent's profile."""
    return {"details_mode": cur.get("details_mode") if cur.get("details_mode") in ("docked", "chat", "window") else "overlay",
            "term_mode": cur.get("term_mode") or "auto", "term_profiles_list": term_profiles(),
            "term_open_mode": "attach" if cur.get("term_open_mode") == "attach" else "hivey",
            "term_agents": [{"name": n, "own": (cur.get("term_profiles") or {}).get(n, ""), "profile": term_profile_for(n) or "",
                             "open_own": (cur.get("term_open") or {}).get(n, ""), "open": term_open_for(n)}
                            for n in agent_names()]}


def agent_names() -> list[str]:
    """The hivey agents on the fleet page that a terminal window can show (for ⚙ Terminal profiles)."""
    try:
        agents = json.loads(FLEET_JSON.read_text()).get("agents", [])
    except (OSError, ValueError):
        return []
    return sorted({str(a.get("name")) for a in agents if a.get("pane") and not a.get("outside") and not a.get("superapp")},
                  key=str.lower)


def profile_terminals() -> None:
    """Give the hivey terminal windows open now their profile (after ⚙ Terminal profiles changed): each
    `hivey agent attach` window its agent's, each hivey window its session's. Terminal only."""
    try:
        agents = json.loads(FLEET_JSON.read_text()).get("agents", [])
        out = subprocess.run(["ps", "-axo", "tty=,command="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, ValueError, subprocess.SubprocessError):
        return
    by_pane = {a.get("pane"): str(a.get("name")) for a in agents if a.get("pane")}
    for line in out.splitlines():
        f = line.split(None, 1)
        if len(f) < 2 or f[0] in ("??", "-"):
            continue
        args = f[1].split()
        if not args or os.path.basename(args[0]) != "hivey":
            continue
        if "attach" in args and "agent" in args:
            name = by_pane.get(args[args.index("attach") + 1] if args.index("attach") + 1 < len(args) else "")
        elif len(args) == 1 or args[1] in ("attach", "--session", "-s", "session"):
            name = args[3] if args[1:3] == ["session", "attach"] and len(args) > 3 else "default"
        else:
            continue
        prof = term_profile_for(name) if name else None
        if prof:
            try:
                subprocess.run(["osascript", "-e", PROFILE_TERMINAL, "/dev/" + f[0], prof], capture_output=True, timeout=10)
            except (OSError, subprocess.SubprocessError):
                return


CLOSE_TERMINAL = """
on run argv
  set wanted to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is wanted then
          if (count of tabs of w) is 1 then close w
          return "ok"
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run
"""
CLOSE_ITERM = """
on run argv
  set wanted to item 1 of argv
  tell application "iTerm"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is wanted then
            close s
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "none"
end run
"""
ROOM_THEMES = ("grid", "space", "craft", "nature", "office", "newyork", "sea", "beach", "singularity", "deepspace")
# Backgrounds you add (⚙ Settings in the hivey app): images or GIFs served with the fleet page, listed here.
BG_LIST = STATE / "backgrounds.json"
BG_DIR = REPORTS / "fleet" / "backgrounds"
BG_EXTS = ("jpg", "jpeg", "png", "gif", "webp")
BG_MAX = 25 * 1024 * 1024


def custom_backgrounds() -> list[dict]:
    """Your added backgrounds: [{"id", "name", "file"}] whose file is still there."""
    try:
        got = json.loads(BG_LIST.read_text())
    except (OSError, ValueError):
        return []
    return [b for b in got if isinstance(b, dict) and re.fullmatch(r"c-[a-z0-9-]{1,40}", str(b.get("id", "")))
            and (BG_DIR / str(b.get("file", ""))).is_file()] if isinstance(got, list) else []


def backgrounds_public() -> list[dict]:
    return [{"id": b["id"], "name": b.get("name") or b["id"], "url": f"backgrounds/{b['file']}"} for b in custom_backgrounds()]


def valid_theme(v: str) -> bool:
    return v in ROOM_THEMES or any(b["id"] == v for b in custom_backgrounds())


def add_background(name: str, ext: str, data: str) -> tuple[bool, str]:
    """Save an image or GIF (base64) as a new background named `name`."""
    import base64
    name, ext = " ".join(str(name).split())[:40], str(ext).lower().lstrip(".")
    if not name or ext not in BG_EXTS:
        return False, "a name and a jpg, png, gif or webp file"
    try:
        blob = base64.b64decode(data, validate=True)
    except (ValueError, TypeError):
        return False, "the file did not arrive whole"
    if not blob or len(blob) > BG_MAX:
        return False, "the file is empty or over 25 MB"
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:24] or "bg"
    have = {b["id"] for b in custom_backgrounds()}
    bid, n = f"c-{slug}", 2
    while bid in have:
        bid, n = f"c-{slug}-{n}", n + 1
    BG_DIR.mkdir(parents=True, exist_ok=True)
    (BG_DIR / f"{bid}.{ext}").write_bytes(blob)
    BG_LIST.write_text(json.dumps(custom_backgrounds() + [{"id": bid, "name": name, "file": f"{bid}.{ext}"}]))
    return True, bid


def remove_background(bid: str, cur: dict) -> None:
    """Delete one added background; views that used it go back to their default."""
    keep = []
    for b in custom_backgrounds():
        if b["id"] == bid:
            (BG_DIR / b["file"]).unlink(missing_ok=True)
        else:
            keep.append(b)
    BG_LIST.write_text(json.dumps(keep))
    for k in ("room_theme", "tasks_theme"):
        if cur.get(k) == bid:
            cur.pop(k)
    cur["page_themes"] = {v: t for v, t in (cur.get("page_themes") or {}).items() if t != bid}
SESSION_NAME = re.compile(r"^[\w.-]{1,64}$")


def open_in_terminal(cmd: str, profile: list[str], what: str) -> bool:
    """A new terminal window running cmd. AppleScript first (it can pick the window's ⚙ Terminal profile);
    when macOS blocks that (Apple Events not allowed for the program that started this server, e.g. the hivey
    app before you allow it), a .command file opened with `open -a Terminal`, which needs no permission."""
    app = TERMINAL_APPS.get(os.environ.get("TERM_PROGRAM", ""), "Terminal")
    script = OPEN_ITERM if app == "iTerm" else OPEN_TERMINAL
    try:
        p = subprocess.run(["osascript", "-e", script, cmd, *profile], capture_output=True, text=True, timeout=15)
        if p.returncode == 0:
            return True
        print(f"terminal for {what}: osascript exit {p.returncode}: {p.stderr.strip()[-300:]}", file=sys.stderr, flush=True)
    except (OSError, subprocess.SubprocessError) as err:
        print(f"terminal for {what}: {err}", file=sys.stderr, flush=True)
    try:
        TERM_DIR.mkdir(parents=True, exist_ok=True)
        f = TERM_DIR / (re.sub(r"[^A-Za-z0-9_-]+", "-", what)[:60] + ".command")
        f.write_text(f"#!/bin/zsh\nclear\n{cmd}\n")
        f.chmod(0o700)
        return subprocess.run(["open", "-a", app, str(f)], capture_output=True, timeout=15).returncode == 0
    except (OSError, subprocess.SubprocessError) as err:
        print(f"terminal for {what}: open -a {app}: {err}", file=sys.stderr, flush=True)
        return False


def open_session_terminal(session: str | None) -> bool:
    """A new terminal window running hivey on this session (`hivey session attach` also starts a stopped one)."""
    exe = hivey_bin()
    if not exe or (session and not SESSION_NAME.match(session)):
        return False
    cmd = shlex.quote(exe) if not session or session == "default" else \
        f"{shlex.quote(exe)} session attach {shlex.quote(session)}"
    # The window ends with hivey (when the session is stopped or you quit). Not `exec`: hivey would inherit the
    # helpers the shell's prompt started, never reap them, and Terminal would ask before closing the window.
    return open_in_terminal(f"{cmd}; exit", profile_args(session or "default"), f"session-{session or 'default'}")


def agent_attach_tty(session: str | None, pane: str) -> str:
    """The tty of a terminal already showing this agent (`hivey [--session S] agent attach <pane>`), or ""."""
    want = "" if not session or session == "default" else session
    try:
        out = subprocess.run(["ps", "-axo", "tty=,command="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
    for line in out.splitlines():
        f = line.split(None, 1)
        if len(f) < 2 or f[0] in ("??", "-"):
            continue
        args = f[1].split()
        if not args or os.path.basename(args[0]) != "hivey" or "agent" not in args or "attach" not in args:
            continue
        i = args.index("attach")
        has = args[args.index("--session") + 1] if "--session" in args and args.index("--session") + 1 < len(args) else ""
        if i + 1 < len(args) and args[i + 1] == pane and has == want:
            return "/dev/" + f[0]
    return ""


def open_agent_terminal(exe: str, session: str | None, pane: str, name: str = "") -> bool:
    """A terminal window with just this agent's terminal (`hivey agent attach`), not the whole hivey workspace.
    A window already showing it comes to the front instead: a second one would take it over (--takeover) and
    leave the first saying "terminal attach taken over". Closing the window leaves the agent running."""
    if not PANE.match(pane) or (session and not SESSION_NAME.match(session)):
        return False
    tty = agent_attach_tty(session, pane)
    if tty and raise_tty(tty):
        return True
    where = "" if not session or session == "default" else f" --session {shlex.quote(session)}"
    # not exec: see open_session_terminal; exit 0: the window closes when hibernation ends the attach
    cmd = f"{shlex.quote(exe)}{where} agent attach {shlex.quote(pane)} --takeover; exit 0"
    return open_in_terminal(cmd, profile_args(name or pane), f"agent-{session or 'default'}-{pane}")


def raise_terminal(session: str | None = None) -> str:
    """Bring the terminal window (and tab) showing this hivey session to the front; when no terminal shows
    it, open a new one on it. Returns "raised", "opened" or "" (nothing worked)."""
    app = TERMINAL_APPS.get(os.environ.get("TERM_PROGRAM", ""), "Terminal")
    mine = client_ttys(session, only=True)
    if not mine:
        return "opened" if open_session_terminal(session) else ""
    script = {"Terminal": RAISE_TERMINAL, "iTerm": RAISE_ITERM}.get(app)
    if script:
        for tty in mine:
            try:
                p = subprocess.run(["osascript", "-e", script, tty], capture_output=True, text=True, timeout=10)
            except (OSError, subprocess.SubprocessError):
                break
            if p.stdout.strip() == "ok":
                prof = term_profile_for(session or "default")  # it keeps its ⚙ Terminal profile
                if prof and app == "Terminal":
                    subprocess.run(["osascript", "-e", PROFILE_TERMINAL, tty, prof], capture_output=True, timeout=10)
                return "raised"
    subprocess.run(["open", "-a", app], capture_output=True, timeout=10)
    return "raised"


def raise_tty(tty: str) -> bool:
    """Bring the Terminal or iTerm tab with this tty to the front."""
    if not re.match(r"^/dev/ttys\d+$", tty):
        return False
    for app, script in (("Terminal", RAISE_TERMINAL), ("iTerm", RAISE_ITERM)):
        if app == "iTerm" and not Path("/Applications/iTerm.app").exists():  # asking for it would open a dialog
            continue
        try:
            p = subprocess.run(["osascript", "-e", script, tty], capture_output=True, text=True, timeout=10)
        except (OSError, subprocess.SubprocessError):
            continue
        if p.stdout.strip() == "ok":
            subprocess.run(["open", "-a", app], capture_output=True, timeout=10)
            return True
    return False


def fleet_desk(desk_id: str) -> dict | None:
    """The desk on the fleet page with this id (pane id, or "<session>/<pane>" outside the default session)."""
    try:
        agents = json.loads(FLEET_JSON.read_text()).get("agents", [])
    except (OSError, ValueError):
        return None
    return next((a for a in agents if a.get("id") == desk_id), None) \
        or next((a for a in agents if a.get("pane") == desk_id and not a.get("sock")), None)


INHERITED = ("HERDR_SOCKET_PATH", "HERDR_CLIENT_SOCKET_PATH", "HERDR_SESSION", "HERDR_PANE_ID", "HERDR_TAB_ID",
             "HERDR_WORKSPACE_ID", "HERDR_PANE_RUNTIME_ID")


def hv(exe: str, sock: str | None, *args: str, timeout: int = 10) -> subprocess.CompletedProcess:
    """Run a hivey command against one session's server (sock None: the one we inherited)."""
    env = None
    if sock:
        env = {k: v for k, v in os.environ.items() if k not in INHERITED}
        env["HERDR_SOCKET_PATH"] = sock
    return subprocess.run([exe, *args], capture_output=True, text=True, timeout=timeout, env=env)


def focus_pane_tab(exe: str, sock: str | None, pane: str) -> bool:
    """Show a pane by focusing its tab (`hivey agent focus` refuses a pane whose agent has exited)."""
    try:
        tab = json.loads(hv(exe, sock, "pane", "get", pane, timeout=5).stdout)["result"]["pane"]["tab_id"]
        return hv(exe, sock, "tab", "focus", tab).returncode == 0
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return False


def live_status(exe: str, sock: str | None, pane: str) -> str | None:
    try:
        return json.loads(hv(exe, sock, "pane", "get", pane, timeout=5).stdout)["result"]["pane"].get("agent_status")
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return None


def waiting_in_prompt(exe: str, sock: str | None, pane: str, command: str) -> bool:
    """True while the command still sits typed in the agent's input box (its Enter not taken yet)."""
    try:
        out = hv(exe, sock, "pane", "read", pane, "--source", "recent", "--lines", "15", timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    try:  # the CLI answers JSON or plain text depending on the version
        out = json.loads(out)["result"].get("text", out)
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return any(re.match(r"^[│|\s]*[>❯›]\s*" + re.escape(command) + r"\s*[│|]?\s*$", line)
               for line in str(out).splitlines()[-10:])


def send_command(exe: str, sock: str | None, pane: str, command: str) -> tuple[bool, str]:
    """Type a slash command into an agent and press Enter as its own key press, so the CLI does not take
    text and Enter as one paste (or let its slash-command menu swallow the Enter); press Enter again
    while the command is still waiting in the input box."""
    p = hv(exe, sock, "pane", "send-text", pane, command)
    if p.returncode != 0:
        return False, (p.stderr or p.stdout).strip()[-200:] or f"{command} failed"
    for wait in (0.5, 1.2, 1.5):
        time.sleep(wait)
        if wait > 0.5 and not waiting_in_prompt(exe, sock, pane, command):
            return True, f"sent {command} and Enter"
        p = hv(exe, sock, "pane", "send-keys", pane, "Enter")
        if p.returncode != 0:
            return False, (p.stderr or p.stdout).strip()[-200:] or "Enter failed"
    time.sleep(1.5)
    if waiting_in_prompt(exe, sock, pane, command):
        return False, f"{command} is typed but the agent has not taken it; press Enter in its terminal"
    return True, f"sent {command} and Enter"


ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)")


def read_pane(exe: str, sock: str | None, pane: str, lines: int = 40) -> tuple[bool, str | dict]:
    """The bottom of an agent's terminal, as text (the chat window shows it live)."""
    try:
        p = hv(exe, sock, "pane", "read", pane, "--source", "recent", "--lines", str(lines), timeout=5)
    except (OSError, subprocess.SubprocessError) as e:
        return False, f"cannot read its terminal: {e}"[:200]
    if p.returncode != 0:
        return False, (p.stderr or p.stdout).strip()[-200:] or "cannot read its terminal"
    out = p.stdout
    try:  # the CLI answers JSON or plain text depending on the version
        out = json.loads(out)["result"].get("text", out)
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return True, {"screen": ANSI_RE.sub("", out).rstrip(), "status": live_status(exe, sock, pane)}


def send_message(exe: str, sock: str | None, pane: str, text: str) -> tuple[bool, str]:
    """Type a message into the agent's input box and press Enter (the chat window's Send)."""
    text = " ".join(text.split())[:4000]  # one line: a pasted newline would only add a line to its input box
    if not text:
        return False, "nothing to send"
    status = live_status(exe, sock, pane)
    if status == "blocked":
        return False, "it is waiting on a question in its terminal: use Approve or Deny, or answer it there"
    ok, msg = send_command(exe, sock, pane, text)
    return ok, "sent" if ok else msg


def answer_agent(exe: str, sock: str | None, pane: str, yes: bool) -> tuple[bool, str]:
    """Approve or deny what the agent is waiting for: a permission prompt in its terminal (Enter picks
    its first option, Yes; Esc says no), or a question it asked in its reply (a short typed answer)."""
    if live_status(exe, sock, pane) == "blocked":
        p = hv(exe, sock, "pane", "send-keys", pane, "Enter" if yes else "esc")
        if p.returncode != 0:
            return False, (p.stderr or p.stdout).strip()[-200:] or "the key press failed"
        return True, "approved" if yes else "denied"
    ok, msg = send_command(exe, sock, pane, "Yes, go ahead." if yes else "No, don't do that. Wait for my instructions.")
    return ok, ("approved" if yes else "denied") if ok else msg


VOICE_DIR = STATE / "voice"


def speak(desk_id: str) -> tuple[bytes | None, str]:
    """What the agent is doing and wants from you, in its own words (no name), spoken by the local Kokoro voice (`tts`):
    an MP3, cached by its text."""
    desk = fleet_desk(desk_id)
    if not desk:
        return None, "unknown agent"
    s = desk.get("summary") or {}
    said = re.sub(r"^[^\w\"'(]+", "", (s.get("bubble") or "").strip())  # drop the leading emoji
    ask = (s.get("needs_you") or "").strip()
    text = said  # what it is doing, in its own words (no name)
    if ask and ask.lower() not in said.lower():
        text += f" {ask}"
    if not text.strip():
        text = (s.get("job") or "Nothing to report.").strip()
    text = re.sub(r"[\U0001F000-\U0001FAFF☀-➿]", "", text)[:600]
    tts = shutil.which("tts") or str(Path.home() / ".local" / "bin" / "tts")
    if not Path(tts).exists():
        return None, "no local voice: the tts command (Kokoro) is not installed"
    import hashlib
    VOICE_DIR.mkdir(parents=True, exist_ok=True)
    out = VOICE_DIR / (hashlib.sha1(text.encode()).hexdigest()[:16] + ".mp3")
    if not out.exists():
        for old in sorted(VOICE_DIR.glob("*.mp3"), key=lambda f: f.stat().st_mtime)[:-50]:
            old.unlink(missing_ok=True)  # keep the 50 newest
        try:
            p = subprocess.run([tts, "-o", str(out), text], capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.SubprocessError) as e:
            return None, f"the local voice failed: {e}"[:200]
        if p.returncode != 0 or not out.exists():
            return None, (p.stderr or p.stdout).strip()[-200:] or "the local voice failed"
    return out.read_bytes(), text


def stop_session(session: str) -> tuple[bool, str]:
    """Stop a (non-default) hivey session: its server and every agent in it, then close its terminal windows."""
    exe = hivey_bin()
    if not exe or not SESSION_NAME.match(session or ""):
        return False, "unknown session"
    if session == "default":
        return False, "the default session is not stopped from here (it runs this fleet); quit it in hivey"
    ttys = client_ttys(session, only=True)
    p = subprocess.run([exe, "session", "stop", session], capture_output=True, text=True, timeout=60)
    if p.returncode != 0:
        return False, (p.stderr or p.stdout).strip()[-200:] or "stop failed"
    time.sleep(1.5)  # let its hivey clients exit
    app = TERMINAL_APPS.get(os.environ.get("TERM_PROGRAM", ""), "Terminal")
    script = {"Terminal": CLOSE_TERMINAL, "iTerm": CLOSE_ITERM}.get(app)
    closed = 0
    for tty in ttys if script else []:
        try:
            r = subprocess.run(["osascript", "-e", script, tty], capture_output=True, text=True, timeout=10)
            closed += r.stdout.strip() == "ok"
        except (OSError, subprocess.SubprocessError):
            pass
    return True, f"session {session} stopped" + (f", {closed} terminal closed" if closed else "")


def delete_hv_session(session: str) -> tuple[bool, str]:
    """🗑 Delete on the fleet page: an empty named session (no agents, no swarms registered in it) is stopped,
    its terminal windows closed, and deleted. A session with agents is refused: move or stop them first."""
    exe = hivey_bin()
    if not exe or not SESSION_NAME.match(session or ""):
        return False, "unknown session"
    if session == "default":
        return False, "the default session cannot be deleted"
    listed = subprocess.run([exe, "session", "list", "--json"], capture_output=True, text=True, timeout=20)
    try:
        info = next((x for x in json.loads(listed.stdout or "{}").get("sessions") or [] if x.get("name") == session), None)
    except (ValueError, AttributeError):
        info = None
    if not info:
        return False, f"there is no session {session}"
    try:
        roots = json.loads((Path(info.get("session_dir") or "") / "swarms.json").read_text()).get("roots") or []
    except (OSError, ValueError, AttributeError):
        roots = []
    if roots:
        return False, f"session {session} still has {len(roots)} swarm{'s' if len(roots) > 1 else ''} registered: not empty"
    if info.get("running"):
        panes = hv(exe, info.get("socket_path"), "pane", "list", timeout=20)
        try:
            agents = [p for p in json.loads(panes.stdout or "{}")["result"]["panes"] if p.get("agent")]
        except (ValueError, KeyError, TypeError):
            return False, f"could not read session {session}'s panes"
        if agents:
            return False, f"session {session} still has {len(agents)} agent{'s' if len(agents) > 1 else ''}: not empty"
        ok, msg = stop_session(session)
        if not ok:
            return False, msg
    p = subprocess.run([exe, "session", "delete", session], capture_output=True, text=True, timeout=30)
    if p.returncode != 0:
        return False, (p.stderr or p.stdout).strip()[-200:] or "delete failed"
    return True, f"session {session} deleted"


def new_hv_session(session: str) -> tuple[bool, str]:
    """＋ New session on the fleet page: start a new named hivey session in a new terminal (`hivey --session <name>`
    creates it); the page then shows it in its session bar."""
    exe = hivey_bin()
    if not exe:
        return False, "hivey not found"
    if not SESSION_NAME.match(session or "") or session == "default":
        return False, "use letters, numbers, - or _ for the name"
    listed = subprocess.run([exe, "session", "list", "--json"], capture_output=True, text=True, timeout=20)
    try:
        names = {s.get("name") for s in json.loads(listed.stdout or "{}").get("sessions") or []}
    except (ValueError, AttributeError):
        names = set()
    if session in names:
        return False, f"session {session} already exists"
    cmd = f"{shlex.quote(exe)} --session {shlex.quote(session)}; exit"  # not exec: see open_session_terminal
    return (True, f"started session {session} in a new terminal") \
        if open_in_terminal(cmd, profile_args(session), f"session-{session}") else (False, "could not open a terminal")


def session_action(session: str) -> tuple[bool, str]:
    """Click on a ship: show that hivey session in a terminal (a new one if none shows it; starts it if stopped)."""
    if not SESSION_NAME.match(session or ""):
        return False, "unknown session"
    how = raise_terminal(session)
    return (True, {"opened": f"opened session {session} in a new terminal", "raised": f"session {session} is in front"}[how]) \
        if how else (False, f"could not open a terminal; run: hivey session attach {session}")


def open_wiki_page(desk: dict, rel: str) -> tuple[bool, str]:
    """Open a page of the agent's own wiki in Obsidian (only .md files inside that wiki)."""
    wiki = desk.get("wiki") or {}
    root = os.path.realpath(wiki.get("dir") or "")
    if not root or not os.path.isdir(root):
        return False, "this agent has no wiki"
    target = os.path.realpath(os.path.join(root, rel or ""))
    if os.path.isdir(target) and target == root:  # the wiki itself: its index
        target = next((os.path.join(root, n) for n in ("index.md", "wiki/index.md") if os.path.isfile(os.path.join(root, n))), "")
    if not target.endswith(".md") or not target.startswith(root + os.sep) or not os.path.isfile(target):
        return False, "not a page of this agent's wiki"
    if wiki.get("vault"):
        p = subprocess.run(["open", "obsidian://open?path=" + urllib.parse.quote(target, safe="")],
                           capture_output=True, text=True, timeout=10)
        return (p.returncode == 0), ("opened in Obsidian" if p.returncode == 0 else (p.stderr or "open failed").strip()[-200:])
    subprocess.run(["open", target], capture_output=True, timeout=10)
    return True, f"opened (not an Obsidian vault yet: in Obsidian, Open folder as vault → {wiki.get('short')})"


def read_wiki_page(desk: dict, rel: str) -> tuple[bool, str | dict]:
    """A page of the agent's own wiki as Markdown, for the reader in its ⓘ Details (the hivey app shows it
    there instead of sending you to Obsidian). rel: a path inside the wiki, "" for its index, or "[[Name]]"
    (a wikilink from another page: found by file name anywhere in the wiki). Only .md files inside it."""
    wiki = desk.get("wiki") or {}
    root = os.path.realpath(wiki.get("dir") or "")
    if not root or not os.path.isdir(root):
        return False, "this agent has no wiki"
    rel = (rel or "").strip()
    if rel.startswith("[[") and rel.endswith("]]"):
        name = rel[2:-2].split("|", 1)[0].split("#", 1)[0].strip().lower()
        name = name[:-3] if name.endswith(".md") else name
        hits = sorted((os.path.join(d, f) for d, dirs, files in os.walk(root) if not os.path.basename(d).startswith(".")
                       for f in files if f.lower() == name.rsplit("/", 1)[-1] + ".md"), key=len)
        hits = [h for h in hits if os.path.relpath(h, root).lower().endswith(name + ".md")] or hits
        if not hits:
            return False, f"no page called {rel[2:-2]} in this wiki"
        target = os.path.realpath(hits[0])
    else:
        target = os.path.realpath(os.path.join(root, rel))
        if target == root:  # the wiki itself: its index
            target = next((os.path.join(root, n) for n in ("wiki/index.md", "index.md") if os.path.isfile(os.path.join(root, n))), "")
    if not target.endswith(".md") or not target.startswith(root + os.sep) or not os.path.isfile(target):
        return False, "not a page of this agent's wiki"
    try:
        text = Path(target).read_text(errors="replace")
    except OSError as e:
        return False, f"could not read it: {e}"
    if len(text) > 400_000:
        text = text[:400_000] + "\n\n…(cut: the page is longer)"
    return True, {"path": os.path.relpath(target, root), "title": Path(target).stem, "text": text, "wiki": wiki.get("short") or ""}


# the unattended defaults hivey's swarm launch gives each CLI (src/swarm/adapter.rs default_args)
NEW_SESSION_ARGS = {
    "claude": "--chrome --dangerously-skip-permissions --model opus",
    "codex": "--dangerously-bypass-approvals-and-sandbox --no-daemon",
    "grok": "--always-approve",
    "agy": "--dangerously-skip-permissions",
}


def new_session(exe: str, sock: str | None, desk: dict, embed: bool = False) -> tuple[bool, str | dict]:
    """＋ on an agent's card: one more session of that agent, fresh (no resume), like hivey's "new pane
    right": its pane splits to the right, in its folder, running the same CLI, and hivey comes forward on it.
    The fleet then shows it joined under the agent's card. Returns {"pane", "text"}.

    `pane split --focus` only moves the session's own focus: a terminal attached to the session keeps showing
    the tab it was on (only workspace/tab/pane/agent focus calls move clients). So the new pane's tab is
    focused explicitly before the terminal comes forward; without it Alyssa's ＋ on hivey-marketing showed
    founder-playbook's tab, where that terminal had been (2026-12-04). In the hivey app (embed) no terminal
    is raised at all: the app opens the new session's chat itself."""
    kind = str(desk.get("cli_id") or "")
    if kind not in NEW_SESSION_ARGS:
        return False, f"a new {desk.get('cli') or kind} session can't be started from here; start it in hivey"
    folder = os.path.expanduser(desk.get("folder") or desk.get("cwd") or "")
    if not folder or not os.path.isdir(folder):
        return False, "could not tell which folder it works in"
    target = str(desk.get("pane") or "")
    if not target:
        return False, "could not tell which pane it is in"
    base = str(desk.get("name") or "agent").split(" · ")[0]
    p = hv(exe, sock, "pane", "split", target, "--direction", "right", "--cwd", folder, *([] if embed else ["--focus"]))
    try:
        res = json.loads(p.stdout or "{}").get("result", {})
        pane = (res.get("pane") or res.get("root_pane") or {}).get("pane_id") or ""
    except ValueError:
        pane = ""
    if p.returncode != 0 or not pane:
        return False, (p.stderr or p.stdout).strip()[-200:] or "could not open a new pane beside it"
    r = hv(exe, sock, "pane", "run", pane, f"{kind} {NEW_SESSION_ARGS[kind]}")
    if r.returncode != 0:
        return False, (r.stderr or r.stdout).strip()[-200:] or "could not start the agent in the new pane"
    text = f"started a fresh {base} session in a new pane on its right"
    if not embed:
        focus_pane_tab(exe, sock, pane)
        raise_terminal(desk.get("hv_session"))
    return True, {"pane": pane, "text": text}


def running_agent_pane(exe: str, sock: str | None, slug: str, key: str) -> str:
    """The pane of a registered agent whose CLI runs now (`hivey agent list`), or "" when it doesn't."""
    try:
        swarms = json.loads(hv(exe, sock, "swarm", "list", "--json", timeout=15).stdout or "{}").get("swarms") or []
        sw = next((x for x in swarms if x.get("slug") == slug), {})
        pane = next((a.get("pane_id") or "" for a in sw.get("agents") or [] if a.get("key") == key), "")
        if not pane:
            return ""
        out = json.loads(hv(exe, sock, "agent", "list", timeout=15).stdout or "{}")
        agents = (out.get("result") or {}).get("agents") or []
    except (ValueError, AttributeError, subprocess.SubprocessError):
        return ""
    return pane if any(a.get("pane_id") == pane and a.get("agent") for a in agents) else ""


def stale_stopped(exe: str) -> bool:
    """A desk the fleet page shows as stopped whose agent runs now (the pass saw it while hivey was starting):
    one `hivey agent list` per session, no model, so the page can refresh it without waiting for its clock."""
    try:
        desks = [a for a in json.loads(FLEET_JSON.read_text()).get("agents", []) if a.get("stopped") and a.get("pane")]
    except (OSError, ValueError):
        return False
    for sock in {d.get("sock") or None for d in desks}:
        try:
            out = json.loads(hv(exe, sock, "agent", "list", timeout=10).stdout or "{}")
        except (ValueError, subprocess.SubprocessError):
            continue
        live = {a.get("pane_id") for a in (out.get("result") or {}).get("agents") or [] if a.get("agent")}
        if any(d.get("pane") in live for d in desks if (d.get("sock") or None) == sock):
            return True
    return False


def restart_stopped(exe: str, desk: dict, embed: bool = False) -> tuple[bool, str | dict]:
    """Open on a stopped desk (a registered agent whose CLI exited): `hivey swarm relaunch <swarm> <agent>`
    on its session restarts it in the shell left in its folder, continuing its conversation. Returns
    {"pane", "text"}; outside the hivey app its terminal then comes forward on it."""
    slug, key = str(desk.get("swarm") or ""), str(desk.get("agent_key") or "")
    if not slug or not key:
        return False, "could not tell which agent this is"
    sock = desk.get("sock") or None
    # The page's snapshot can be stale (taken while hivey was starting, or with refresh on reload only):
    # an agent that runs again just opens. Relaunching it would fail ("already running") and restart its addons.
    live = running_agent_pane(exe, sock, slug, key)
    if live:
        if not embed:
            focus_pane_tab(exe, sock, live)
            raise_terminal(desk.get("hv_session"))
        return True, {"pane": live, "text": "it is running"}
    p = hv(exe, sock, "swarm", "relaunch", slug, key, timeout=90)
    said = (p.stderr or p.stdout or "").strip()
    if p.returncode != 0 or "already running" in said or "nothing to relaunch" in said:
        return False, said[-200:] or f"could not start {key}"
    pane = ""
    try:
        swarms = json.loads(hv(exe, sock, "swarm", "list", "--json", timeout=15).stdout or "{}").get("swarms") or []
        sw = next((x for x in swarms if x.get("slug") == slug), {})
        pane = next((a.get("pane_id") or "" for a in sw.get("agents") or [] if a.get("key") == key), "")
    except (ValueError, AttributeError, subprocess.SubprocessError):
        pass
    if pane and not embed:
        focus_pane_tab(exe, sock, pane)
        raise_terminal(desk.get("hv_session"))
    return True, {"pane": pane, "text": f"started {key} again, continuing its conversation"}


# hivey: the flags of an outside Claude Code session carried into hivey when it moves (simple ones only)
ADOPT_FLAGS = {"--dangerously-skip-permissions": 0, "--chrome": 0, "--model": 1, "--permission-mode": 1}
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def adopt_outside(exe: str, desk: dict) -> tuple[bool, str | dict]:
    """Move a Claude Code session from a plain terminal tab into the current hivey session: check it is still
    the same live session (~/.claude/sessions/<pid>.json), end it there (SIGTERM; its log is already on disk),
    then resume the conversation in a new workspace in its folder. Returns {"pane", "text"}."""
    try:
        pid = int(desk.get("pid") or 0)
    except (TypeError, ValueError):
        pid = 0
    session, folder = str(desk.get("session") or ""), str(desk.get("folder") or "")
    if pid <= 1 or not UUID.match(session) or not os.path.isdir(folder):
        return False, "this session can't be moved (no session id or folder)"
    try:
        live = json.loads((Path.home() / ".claude/sessions" / f"{pid}.json").read_text())
    except (OSError, ValueError):
        live = {}
    if live.get("sessionId") != session or not pid_alive(pid):
        return False, "that session is no longer running in its terminal; refresh the fleet (⌘R)"
    if live.get("status") == "busy":
        return False, "it is working right now; move it when it is idle"
    args = (subprocess.run(["ps", "-o", "args=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout or "").split()
    flags, i = [], 0
    while i < len(args):
        n = ADOPT_FLAGS.get(args[i])
        if n is not None and i + n < len(args):
            flags += args[i:i + n + 1]
            i += n
        i += 1
    try:
        os.kill(pid, 15)
    except OSError as e:
        return False, f"could not close it in its terminal: {e}"
    for _ in range(40):
        if not pid_alive(pid):
            break
        time.sleep(0.2)
    else:
        return False, "it did not close in its terminal; quit it there (/exit) and try again"
    label = (Path(folder).name or "chat")[:40]
    p = hv(exe, None, "workspace", "create", "--cwd", folder, "--label", label, "--focus", timeout=20)
    try:
        pane = json.loads(p.stdout)["result"]["root_pane"]["pane_id"]
    except (ValueError, KeyError, TypeError):
        return False, f"closed it in its terminal, but hivey could not open a workspace: {(p.stderr or p.stdout).strip()[-200:]}"
    cmd = shlex.join(["claude", "--resume", session, *flags])
    r = hv(exe, None, "pane", "run", pane, cmd, timeout=20)
    if r.returncode != 0:
        return False, f"opened {pane} but could not start Claude there: {(r.stderr or r.stdout).strip()[-200:]}"
    return True, {"pane": pane, "text": f"moved into hivey ({label}, {pane})"}


def fleet_action(desk_id: str, action: str, session: str = "", path: str = "", text: str = "",
                 extra: dict | None = None) -> tuple[bool, str | dict]:
    if action == "session":
        return session_action(session)
    if action == "session-ensure":  # the hivey app opens a chat of this session: a terminal on it, only if none shows it
        if not SESSION_NAME.match(session or ""):
            return False, "bad session name"
        if client_ttys(session, only=True):
            return True, f"session {session} is already open in a terminal"
        return (True, f"opened a terminal on session {session}") if open_session_terminal(session) \
            else (False, f"could not open a terminal on session {session}")
    if action == "stop-session":
        return stop_session(session)
    if action == "delete-hv-session":  # the fleet page's 🗑 Delete on an empty session
        return delete_hv_session(session)
    if action == "new-hv-session":  # the fleet page's ＋ New session: a terminal on a new named session
        return new_hv_session(session)
    if action == "job-board":
        return job_board()
    exe = hivey_bin()
    if not exe:
        return False, "hivey not found"
    desk = fleet_desk(desk_id)
    if action == "wiki-read":  # a wiki page for the reader in ⓘ Details (any desk: the wiki is on disk)
        return read_wiki_page(desk, path) if desk else (False, "unknown agent")
    if desk and desk.get("outside"):  # a Claude session in a plain terminal tab: hivey can't type into it
        if action in ("focus", "terminal"):
            return (True, "its terminal tab is in front") if raise_tty(desk.get("tty") or "") else \
                (False, "runs outside hivey; could not find its terminal tab")
        if action == "wiki":
            return open_wiki_page(desk, path)
        if action == "adopt":  # hivey: move it into hivey (it closes in its tab and resumes in a new workspace)
            return adopt_outside(exe, desk)
        return False, "it runs outside hivey, so only opening its terminal works; start it in hivey for the rest"
    embed = bool((extra or {}).get("embed"))
    if desk and desk.get("stopped"):  # hivey: a registered agent whose CLI exited (it may have no pane left)
        if action in ("focus", "terminal"):
            return restart_stopped(exe, desk, embed)
        if action == "wiki":
            return open_wiki_page(desk, path)
        return False, f"{desk.get('name') or 'it'} is stopped; open it to start it again"
    pane = (desk or {}).get("pane") or ""
    if not desk or not PANE.match(pane):
        return False, "unknown agent"
    sock = desk.get("sock") or None
    if action == "wiki":  # works for asleep agents too: their wiki is on disk
        return open_wiki_page(desk, path)
    if action in ("auto-start", "auto-stop"):  # Auto Mode: a supervisor keeps it working toward a goal
        import automode
        if action == "auto-stop":
            run = automode.active_for(desk_id)
            return automode.stop(run["id"]) if run else (False, "Auto Mode is not on")
        extra = extra or {}
        try:
            hours = float(extra.get("hours") or 0)
        except (TypeError, ValueError):
            hours = 0
        return automode.start(desk_id, hours, str(extra.get("goal") or ""))
    if desk.get("asleep"):  # an agent of a stopped session: start the session (compact/clear wait until then)
        if action in ("focus", "terminal"):
            return session_action(desk.get("hv_session") or "")
        return False, f"session {desk.get('hv_session')} is stopped; open it first"
    if action == "new-session":
        return new_session(exe, sock, desk, embed)
    if action == "terminal" and term_open_for(str(desk.get("name") or "")) == "hivey":
        action = "focus"  # this agent's 🖥️ Terminal opens hivey (its session) on its pane, like ↗ Open
    if action == "focus":
        if desk.get("hibernated"):  # hivey stopped it while idle: resume its conversation in its pane
            hv(exe, sock, "hibernate", "wake", pane, timeout=20)
        p = hv(exe, sock, "agent", "focus", pane)
        if p.returncode != 0 and not focus_pane_tab(exe, sock, pane):  # the agent exited: its pane is a shell now
            return False, (p.stderr or p.stdout).strip()[-200:] or "focus failed"
        how = raise_terminal(desk.get("hv_session"))
        where = desk.get("hv_session") or "default"
        return True, {"opened": f"opened in a new terminal on session {where}",
                      "raised": "opened in hivey"}.get(how, "focused in hivey (bring its terminal forward yourself)")
    if action == "terminal":  # 🖥️ Terminal: only this agent, in a window of its own
        if desk.get("hibernated"):
            hv(exe, sock, "hibernate", "wake", pane, timeout=20)
        return (True, "opened its terminal in a new window") if open_agent_terminal(exe, desk.get("hv_session"), pane, str(desk.get("name") or "")) \
            else (False, "could not open a terminal window")
    if action == "clean-claude-md":
        return clean_claude_md(exe, sock, pane)
    if action == "read":  # the chat window's live terminal
        return read_pane(exe, sock, pane)
    if action == "send":
        return send_message(exe, sock, pane, text)
    if action in ("approve", "deny"):
        return answer_agent(exe, sock, pane, action == "approve")
    if action in ("compact", "clear"):
        status = live_status(exe, sock, pane)
        if status in ("working", "blocked"):
            return False, f"it is {status} now; try when it is idle"
        return send_command(exe, sock, pane, f"/{action}")
    return False, "unknown action"


def job_board() -> tuple[bool, str]:
    """Start hivey-job-creator's board server if it isn't running (`job.py board`); the page then
    opens the job's board link."""
    script = Path.home() / ".claude" / "skills" / "hivey-job-creator" / "scripts" / "job.py"
    if not script.exists():
        return False, "the hivey-job-creator skill is not installed (run hivey update)"
    try:
        p = subprocess.run([sys.executable, "-I", str(script), "board"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as e:
        return False, f"cannot start the job board: {e}"[:200]
    if p.returncode != 0:
        return False, (p.stderr or p.stdout).strip()[-200:] or "the job board did not start"
    return True, "job board running"


def clean_claude_md(exe: str, sock: str | None, pane: str) -> tuple[bool, str]:
    """`hivey claude-md clean <pane>` in the background: it takes minutes (Opus rewrites the file), then
    restarts the agent once it is idle."""
    env = dict(os.environ)  # like hv(): the inherited session unless the desk names one
    if sock:
        env = {k: v for k, v in env.items() if k not in INHERITED}
        env["HERDR_SOCKET_PATH"] = sock
    log = STATE / f"claude-md-{pane.replace(':', '-')}.log"
    try:
        STATE.mkdir(parents=True, exist_ok=True)
        with open(log, "ab") as out:
            subprocess.Popen([exe, "claude-md", "clean", pane], stdout=out, stderr=out,
                             stdin=subprocess.DEVNULL, env=env, start_new_session=True)
    except OSError as e:
        return False, f"cannot start the clean-up: {e}"
    return True, "Opus is shortening its CLAUDE.md (a few minutes); then it restarts with the new file"


def running(current_only: bool = True) -> int | None:
    """The port of our server; with current_only, None for an older version (it lacks new actions)."""
    try:
        port = int(json.loads(INFO.read_text())["port"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{PING}", timeout=1) as r:
            body = r.read()
    except OSError:
        return None
    if not body.startswith(MARK):
        return None
    return port if body == MARK + b" " + VERSION or not current_only else None


def server_hivey() -> str | None:
    """The hivey binary the running server reads agents and sessions with."""
    try:
        return json.loads(INFO.read_text()).get("hivey")
    except (OSError, ValueError, AttributeError):
        return None


def port_free(port: int) -> bool:
    import socket
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def ensure() -> int | None:
    """The running server's port, starting one in the background when there is none."""
    port = running()
    if port and (port == PREFERRED_PORT or not port_free(PREFERRED_PORT)) and server_hivey() == hivey_bin():
        return port
    # older version, on another port while ours is free, or reading another hivey (a dev build started
    # it: that binary talks to the hivey-dev server, so the fleet would show its agents, not yours)
    if port or running(current_only=False):
        try:
            os.kill(int(json.loads(INFO.read_text())["pid"]), 15)
            time.sleep(0.3)
        except (OSError, ValueError, KeyError, TypeError):
            pass
    STATE.mkdir(parents=True, exist_ok=True)
    with open(STATE / "server.log", "a") as fh:
        subprocess.Popen([sys.executable, "-I", str(SCRIPTS / "agent_map.py"), "serve"], stdin=subprocess.DEVNULL,
                         stdout=fh, stderr=fh, start_new_session=True)
    for _ in range(50):
        time.sleep(0.1)
        port = running()
        if port:
            return port
    return None


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "hivey-agent-map"
    busy = threading.Lock()
    last_used = time.time()
    fleet_polled = 0.0
    fleet_full = 0.0  # last full (all re-summarized) fleet refresh started by this server

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(REPORTS), **kwargs)

    def log_message(self, *args) -> None:  # quiet
        pass

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")  # a refresh must show the new pages
        super().end_headers()

    def answer(self, code: int, body: bytes, kind: str = "application/json") -> None:
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        Handler.last_used = time.time()
        if self.path == PING:
            return self.answer(200, MARK + b" " + VERSION, "text/plain")
        path, _, query = self.path.partition("?")
        if path == "/fleet" or path == LEGACY_PAGE or path.startswith(LEGACY_PAGE + "/"):  # old links: /fleet/
            self.send_response(301)
            self.send_header("Location", "/fleet/" + ("?" + query if query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        if path == "/hv-close-details":  # ✕ Close in ⓘ Details in its own window: the hivey app closes the window
            return self.answer(200, b"<!doctype html><meta charset=utf-8><title>details closed</title>"
                               b"<body style='font:14px system-ui;background:#0b1020;color:#94a3b8;padding:24px'>"
                               b"Details closed. You can close this window.</body>", "text/html; charset=utf-8")
        if path == "/fleet/fleet.json":
            Handler.fleet_polled = time.time()
        if self.path.split("?")[0] == "/hv-jobs":
            return self.jobs()
        if path == "/hv-evolve":
            return self.evolve()
        if path == "/hv-job-health":
            return self.job_health()
        if path == "/hv-dashboard-status":
            return self.dashboard_status()
        if path == "/hv-dashboard-open":
            return self.dashboard_open(query)
        return super().do_GET()

    def job_health(self) -> None:
        """Failing scheduled jobs, live (the nightly report is up to a day old)."""
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):  # log tails stay local
            return self.answer(403, b'{"ok":false,"error":"local pages only"}')
        try:
            import agent_map
            import report
            jobs = agent_map.cron_jobs() + agent_map.launchd_jobs()
        except Exception as e:  # a broken scan must not take the fleet page down
            return self.answer(200, json.dumps({"ok": False, "error": str(e)[:300]}).encode())
        out = {"ok": True, "checked": time.strftime("%Y-%m-%dT%H:%M"), "total": len(jobs), "failed": [], "check": []}
        for j in jobs:
            emo, words = report.job_state(j)
            if emo not in ("❌", "⚠️"):
                continue
            failed = j.get("status", "").startswith("exit")
            out["failed" if failed else "check"].append({
                "name": j["name"], "kind": j["kind"], "schedule": j.get("schedule", ""), "status": j.get("status"),
                "words": words, "error": j.get("last_error", ""), "errors": j.get("errors", []),
                "log": j.get("log", ""), "when": j.get("last_run") or j.get("log_modified") or "",
                "tail": (j.get("tail") or [])[-15:]})
        return self.answer(200, json.dumps(out).encode())

    def dashboard_status(self) -> None:
        """Which of the saved dashboards answer right now (the dots on the Dashboards tab)."""
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return self.answer(403, b'{"ok":false,"error":"local pages only"}')
        import dashboards
        return self.answer(200, json.dumps({"ok": True, "status": dashboards.status()}).encode())

    def dashboard_open(self, query: str) -> None:
        """The frame (or new tab) for one dashboard: a redirect to its URL with its token, for this page only."""
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}") or \
                self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            return self.answer(403, b"only the fleet page can open its dashboards", "text/plain")
        import dashboards
        d = dashboards.find(urllib.parse.parse_qs(query).get("id", [""])[0])
        if not d:
            return self.answer(404, b"no such dashboard", "text/plain")
        try:
            url = dashboards.open_url(d)
        except (RuntimeError, OSError, subprocess.SubprocessError) as e:
            return self.answer(500, f"cannot read the login token: {e}".encode(), "text/plain; charset=utf-8")
        self.send_response(302)
        self.send_header("Location", url)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", "0")
        self.end_headers()
        return None

    def evolve(self) -> None:
        """The fleet page's Self-improve tab: the hivey-evolve page, started first when it isn't running."""
        script = Path.home() / ".claude" / "skills" / "hivey-evolve" / "scripts" / "evolve.py"
        url = ""
        if script.is_file():
            try:
                out = subprocess.run([sys.executable, "-I", str(script), "open", "--no-open"], capture_output=True,
                                     text=True, timeout=15, stdin=subprocess.DEVNULL).stdout
                url = next((ln.strip() for ln in out.splitlines() if ln.startswith("http://127.0.0.1:")), "")
            except (OSError, subprocess.SubprocessError):
                url = ""
        if url:
            self.send_response(302)
            self.send_header("Location", url)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        body = ("<!doctype html><meta charset=utf-8><body style=\"font:15px system-ui;background:#0b0e15;color:#cbd5e1;"
                "display:grid;place-items:center;height:90vh;margin:0\"><div style=\"text-align:center\">"
                "<div style=\"font-size:34px\">🔁</div><p><b>The self-improve page didn't start.</b></p>"
                "<p style=\"opacity:.7\">Run <code>hivey evolve open</code> in a terminal, or see "
                "~/.hivey/evolve/server.log.</p></div></body>")
        return self.answer(200, body.encode(), "text/html; charset=utf-8")

    def jobs(self) -> None:
        """The fleet page's Jobs tab: the latest agent jobs page, or the first report being built."""
        import report
        folder = report.latest_report()
        page = next((p for p in report.PAGES if folder and (folder / p).is_file()), None)
        if folder and page:
            rel = "latest" if report.LATEST.exists() and report.LATEST.resolve() == folder.resolve() else folder.name
            self.send_response(302)
            self.send_header("Location", f"/{rel}/{page}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        if not report.first_run_busy():
            log = open(STATE / "first-run.log", "a")
            subprocess.Popen([sys.executable, "-I", str(SCRIPTS / "agent_map.py"), "open", "--no-open"],
                             stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
            log.close()
        body = ("<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=5>"
                "<body style=\"font:15px system-ui;background:#0b0e15;color:#cbd5e1;display:grid;place-items:center;"
                "height:90vh;margin:0\"><div style=\"text-align:center\"><div style=\"font-size:34px\">📊</div>"
                "<p><b>Building your first agent jobs report…</b></p><p style=\"opacity:.7\">Stats, logs and "
                "sessions take a few seconds; the map is drawn in the background. This page reloads by itself."
                "</p></div></body>")
        return self.answer(200, body.encode(), "text/html; charset=utf-8")

    def do_POST(self) -> None:
        Handler.last_used = time.time()
        port = self.server.server_address[1]
        if self.path not in ("/hv-refresh", "/hv-fleet-refresh", "/hv-fleet-action", "/hv-fleet-settings", "/hv-fleet-say"):
            return self.answer(404, b'{"ok":false,"error":"not found"}')
        if self.headers.get("Origin") not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return self.answer(403, b'{"ok":false,"error":"only the agent map pages can do this"}')
        if self.path in ("/hv-fleet-refresh", "/hv-fleet-settings"):
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 40 * 1024 * 1024)  # an added background
                req = json.loads(self.rfile.read(length) or b"{}")
                req = req if isinstance(req, dict) else {}
            except ValueError:
                req = {}
            if self.path == "/hv-fleet-settings":
                cur = fleet_settings()
                if "every" in req:
                    if req.get("every") not in EVERY_MODES:
                        return self.answer(400, b'{"ok":false,"error":"every: minute, 5min, 15min, 1h or reload"}')
                    cur["every"] = req["every"]
                if "space" in req:  # the background: "random" (new each load) or a scene "1".."6"
                    if str(req["space"]) not in ("random", "1", "2", "3", "4", "5", "6"):
                        return self.answer(400, b'{"ok":false,"error":"space: random or 1..6"}')
                    cur["space"] = str(req["space"])
                if "track" in req:  # the music: "random" (new each load, then the next) or a track "1".."10"
                    if not re.fullmatch(r"random|[1-9]|10", str(req["track"])):
                        return self.answer(400, b'{"ok":false,"error":"track: random or 1..10"}')
                    cur["track"] = str(req["track"])
                if "ships" in req:  # the ship positions you dragged on the fleet page
                    cur["ships"] = clean_ships(req["ships"])
                if "spots" in req:  # where you pinned each card on the room's walls
                    cur["spots"] = clean_spots(req["spots"])
                if "walls" in req:  # the wall you chose for each agent in the fleet room
                    cur["walls"] = clean_walls(req["walls"])
                if "wall_names" in req:  # the names you gave the room's two walls
                    cur["wall_names"] = clean_wall_names(req["wall_names"])
                if "favorites" in req:  # the agents you starred in the fleet room
                    cur["favorites"] = clean_favorites(req["favorites"])
                if "session_labels" in req:  # the names you gave hivey sessions on the fleet pages (✎ Rename)
                    cur["session_labels"] = clean_labels(req["session_labels"])
                if "pinned_sessions" in req:  # the hivey sessions pinned as buttons beside the session picker
                    cur["pinned_sessions"] = clean_pinned(req["pinned_sessions"])
                if "room_theme" in req:  # the fleet room's backdrop
                    if not valid_theme(str(req["room_theme"])):
                        return self.answer(400, b'{"ok":false,"error":"room_theme: unknown theme"}')
                    cur["room_theme"] = str(req["room_theme"])
                if isinstance(req.get("add_background"), dict):  # ⚙ Settings → Backgrounds → Add
                    ab = req["add_background"]
                    ok, msg = add_background(ab.get("name", ""), ab.get("ext", ""), ab.get("data", ""))
                    if not ok:
                        return self.answer(400, json.dumps({"ok": False, "error": msg}).encode())
                if isinstance(req.get("remove_background"), str):
                    remove_background(req["remove_background"], cur)
                if isinstance(req.get("page_themes"), dict):  # Board, List, Dashboards: each view's own backdrop
                    themes = {str(k): str(v) for k, v in req["page_themes"].items()
                              if str(k) in ("board", "list", "dash") and (valid_theme(str(v)) or str(v) == "plain")}
                    cur["page_themes"] = {**(cur.get("page_themes") or {}), **themes}
                if "tasks_theme" in req:  # the 📋 Tasks room's own backdrop
                    if not valid_theme(str(req["tasks_theme"])):
                        return self.answer(400, b'{"ok":false,"error":"tasks_theme: unknown theme"}')
                    cur["tasks_theme"] = str(req["tasks_theme"])
                recolor = False
                if "term_mode" in req:  # ⚙ Terminal profiles: "auto" (each agent its own), "default" or a profile
                    mode = str(req["term_mode"])
                    if mode not in ("auto", "default") and mode not in term_profiles():
                        return self.answer(400, b'{"ok":false,"error":"term_mode: auto, default or a Terminal profile"}')
                    recolor = recolor or cur.get("term_mode", "auto") != mode
                    cur["term_mode"] = mode
                if "details_mode" in req:  # where ⓘ Details opens: over the page, docked beside it, beside the agent's chat, or its own window
                    if req["details_mode"] not in ("overlay", "docked", "chat", "window"):
                        return self.answer(400, b'{"ok":false,"error":"details_mode: overlay, docked, chat or window"}')
                    cur["details_mode"] = req["details_mode"]
                if "term_open_mode" in req:  # how 🖥️ Terminal opens, for every agent: "attach" or "hivey"
                    if req["term_open_mode"] not in ("attach", "hivey"):
                        return self.answer(400, b'{"ok":false,"error":"term_open_mode: attach or hivey"}')
                    cur["term_open_mode"] = req["term_open_mode"]
                if isinstance(req.get("term_open"), dict):  # one agent's own: {"agent": name, "how": attach|hivey|""}
                    who, how = str(req["term_open"].get("agent") or ""), str(req["term_open"].get("how") or "")
                    if not who or len(who) > 200 or how not in ("", "attach", "hivey"):
                        return self.answer(400, b'{"ok":false,"error":"term_open: an agent and attach or hivey"}')
                    own = dict(cur.get("term_open") or {})
                    if how:
                        own[who] = how
                    else:
                        own.pop(who, None)
                    cur["term_open"] = own
                if isinstance(req.get("term_profile"), dict):  # one agent's own profile: {"agent": name, "profile": p|""}
                    who, prof = str(req["term_profile"].get("agent") or ""), str(req["term_profile"].get("profile") or "")
                    if not who or len(who) > 200 or (prof and prof not in term_profiles()):
                        return self.answer(400, b'{"ok":false,"error":"term_profile: an agent and a Terminal profile"}')
                    own = dict(cur.get("term_profiles") or {})
                    if prof:
                        own[who] = prof
                    else:
                        own.pop(who, None)
                    cur["term_profiles"] = own
                    recolor = True
                import dashboards
                if "dashboards" in req:  # the Dashboards tab's list, replaced whole (bad entries dropped, tokens kept)
                    cur["dashboards"] = dashboards.clean(req["dashboards"], dashboards.clean(cur.get("dashboards")))
                if "dashboards" in req or "dashboard_folders" in req:  # the topic folders, in order (may be empty)
                    cur["dashboard_folders"] = dashboards.clean_folders(req.get("dashboard_folders", cur.get("dashboard_folders")),
                                                                        dashboards.clean(cur.get("dashboards")))
                if isinstance(req.get("dashboard_token"), str) and req["dashboard_token"].strip():  # write-only
                    cur["dashboard_token"] = req["dashboard_token"].strip()[:4000]
                dashboards.write(cur)  # owner-only: it can hold dashboard tokens
                if recolor:  # the hivey windows already open take the new colour too (in the background)
                    threading.Thread(target=profile_terminals, daemon=True).start()
                return self.answer(200, json.dumps({"ok": True, "every": fleet_every(), "space": cur.get("space"), "track": cur.get("track"),
                                                    "ships": cur.get("ships", {}),
                                                    "spots": clean_spots(cur.get("spots")), "walls": clean_walls(cur.get("walls")), "wall_names": clean_wall_names(cur.get("wall_names")), "favorites": clean_favorites(cur.get("favorites")), "pinned_sessions": clean_pinned(cur.get("pinned_sessions")), "session_labels": clean_labels(cur.get("session_labels")),
                                                    "room_theme": cur.get("room_theme"),
                                                    "tasks_theme": cur.get("tasks_theme"),
                                                    "page_themes": cur.get("page_themes") or {},
                                                    "custom_backgrounds": backgrounds_public(),
                                                    **term_settings(cur),
                                                    "dashboards": dashboards.public(dashboards.clean(cur.get("dashboards"))),
                                                    "dashboard_folders": dashboards.clean_folders(cur.get("dashboard_folders"),
                                                                                                  dashboards.clean(cur.get("dashboards"))),
                                                    "default_token": bool(dashboards.default_token())}).encode())
            every = fleet_every()
            # a page load or ⟳: a full pass with the model (the page is written first, the summaries follow);
            # {"quick": true} (after an action such as Approve): a pass without the model
            quick = bool(req.get("quick"))
            Handler.fleet_polled = time.time()
            if not quick:
                Handler.fleet_full = time.time()
            start_fleet_refresh(llm=not quick, quick=quick)
            return self.answer(200, json.dumps({"ok": True, "started": True, "every": every,
                                                "space": fleet_settings().get("space"), "track": fleet_settings().get("track"),
                                                "ships": clean_ships(fleet_settings().get("ships")),
                                                "spots": clean_spots(fleet_settings().get("spots")), "walls": clean_walls(fleet_settings().get("walls")), "wall_names": clean_wall_names(fleet_settings().get("wall_names")), "favorites": clean_favorites(fleet_settings().get("favorites")), "pinned_sessions": clean_pinned(fleet_settings().get("pinned_sessions")), "session_labels": clean_labels(fleet_settings().get("session_labels")),
                                                "room_theme": fleet_settings().get("room_theme"),
                                                "tasks_theme": fleet_settings().get("tasks_theme"),
                                                "page_themes": fleet_settings().get("page_themes") or {},
                                                "custom_backgrounds": backgrounds_public(),
                                                **term_settings(fleet_settings()),
                                                "dashboards": dashboards_public(),
                                                "dashboard_folders": dashboard_folders(),
                                                "default_token": has_default_token()}).encode())
        if self.path == "/hv-fleet-say":
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 4096)
                req = json.loads(self.rfile.read(length) or b"{}")
                audio, said = speak(str(req.get("id") or ""))
            except (ValueError, OSError, subprocess.SubprocessError) as e:
                audio, said = None, str(e)[:200]
            if audio is None:
                return self.answer(200, json.dumps({"ok": False, "message": said}).encode())
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(audio)))
            self.send_header("X-Said", urllib.parse.quote(said))
            self.end_headers()
            self.wfile.write(audio)
            return
        if self.path == "/hv-fleet-action":
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 16384)
                req = json.loads(self.rfile.read(length) or b"{}")
                ok, msg = fleet_action(str(req.get("id") or req.get("pane") or ""), str(req.get("action", "")),
                                        str(req.get("session") or ""), str(req.get("path") or ""),
                                        str(req.get("text") or ""), {k: req.get(k) for k in ("hours", "goal", "embed")})
            except (ValueError, OSError, subprocess.SubprocessError) as e:
                ok, msg = False, str(e)[:200]
            return self.answer(200, json.dumps({"ok": ok, "message": msg}).encode())
        start = time.time()
        with Handler.busy:  # two clicks: the second waits and then sees the fresh pages
            try:
                p = subprocess.run([sys.executable, "-I", str(SCRIPTS / "agent_map.py"), "refresh"],
                                   capture_output=True, text=True, timeout=900)
                ok, err = p.returncode == 0, (p.stderr or p.stdout).strip()[-300:]
            except (OSError, subprocess.SubprocessError) as e:
                ok, err = False, str(e)
        Handler.last_used = time.time()
        body = {"ok": ok, "seconds": round(time.time() - start)}
        if not ok:
            body["error"] = err or "the scan failed (see ~/.hivey/agent-map/reports/latest/nightly.log)"
        return self.answer(200, json.dumps(body).encode())


def migrate_legacy() -> None:
    """The fleet page was called the agent office: move its saved files to their new names, once."""
    old = "off" + "ice"  # spelled apart so a search for the old name finds only this migration
    for name, new in ((f"{old}-settings.json", FLEET_SETTINGS), (f"{old}-cache.json", STATE / "fleet-cache.json"),
                      (f"{old}.log", STATE / "fleet.log")):
        src = STATE / name
        try:
            if src.is_file() and not new.exists():
                src.rename(new)
        except OSError:
            pass
    shutil.rmtree(STATE / f"{old}-run", ignore_errors=True)  # an empty working folder, now fleet-run/
    shutil.rmtree(REPORTS / old, ignore_errors=True)  # the old page and data; fleet.py writes reports/fleet/


def serve() -> int:
    migrate_legacy()
    REPORTS.mkdir(parents=True, exist_ok=True)
    try:
        # a restart after an update keeps its port, so open pages keep talking to it
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", int(os.environ.pop("HV_AGENT_MAP_PORT", "") or PREFERRED_PORT)),
                                                Handler)
    except OSError:  # taken: any free port
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = httpd.server_address[1]
    INFO.write_text(json.dumps({"port": port, "pid": os.getpid(), "hivey": hivey_bin()}))

    restart = threading.Event()

    def watchdog() -> None:
        while True:
            time.sleep(60)
            if Handler.busy.locked():
                continue
            if time.time() - Handler.last_used > IDLE_SECONDS:
                httpd.shutdown()
                return
            if code_stamp() != STAMP:  # a hivey update changed the scripts: restart on the new code
                restart.set()
                httpd.shutdown()
                return

    def fleet_clock() -> None:
        """While a fleet page is open: a pass without the model (no tokens: status, context, screens, the
        task log) every 10 seconds ("minute" mode, the default), or every 5 / 15 / 60 minutes as the ⏱
        setting says. The model only runs when the page is opened or reloaded and on ⟳."""
        last_stale_check = 0.0
        while True:
            time.sleep(2)
            every = fleet_every()
            if time.time() - Handler.fleet_polled > FLEET_WATCHED:
                continue
            # hivey: slower modes still fix a card shown as stopped whose agent runs (checked every 10 s)
            if every != "minute" and time.time() - last_stale_check >= FLEET_LIVE:
                last_stale_check = time.time()
                exe = hivey_bin()
                if exe and stale_stopped(exe):
                    start_fleet_refresh(llm=False, quick=True)
                    time.sleep(3)
                    continue
            if every == "reload":
                continue
            try:
                age = time.time() - FLEET_JSON.stat().st_mtime
            except OSError:
                age = FLEET_EVERY
            if age >= (FLEET_LIVE if every == "minute" else FULL_EVERY.get(every, FLEET_EVERY)):
                start_fleet_refresh(llm=False, quick=True)
                time.sleep(3)  # a pass takes about a second

    threading.Thread(target=watchdog, daemon=True).start()
    threading.Thread(target=fleet_clock, daemon=True).start()
    print(f"agent map pages: http://127.0.0.1:{port}/latest/agent-stats.html", flush=True)
    httpd.serve_forever()
    httpd.server_close()
    if restart.is_set():  # same port and pid: open pages keep working and pick up the new code
        print("agent map server: its scripts changed (hivey update), restarting", flush=True)
        os.environ["HV_AGENT_MAP_PORT"] = str(port)
        os.execv(sys.executable, [sys.executable, "-I", str(SCRIPTS / "agent_map.py"), "serve"])
    try:
        if json.loads(INFO.read_text()).get("pid") == os.getpid():
            INFO.unlink()
    except (OSError, ValueError):
        pass
    return 0
