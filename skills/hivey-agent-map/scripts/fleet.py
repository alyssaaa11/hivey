"""The agent fleet: what every live agent is doing now, drawn as a 3D fleet of desks.

One desk per agent you talk to in hivey: solo agents, extra sessions in a space, and each swarm's
coordinator (a swarm's workers and critics are folded into their coordinator's desk as its team).
For each desk it reads two things:

  terminal      `hivey pane read <pane>`: the bottom of its screen (what it is doing right now,
                a permission prompt, a question for you), for any CLI (Claude Code, Codex, Grok, agy)
  session log   the Claude Code transcript of its session (~/.claude/projects/*/<session>.jsonl):
                context size (input + cache tokens of the last reply), model, your last prompt, the
                session's recap (away_summary) and its last replies

Haiku (`claude -p --model haiku`, no tools, no session saved) turns them into a short summary per
desk: the current job, a speech-bubble line, what it achieved, what it waits for and whether to keep,
/compact or /clear the conversation. Only desks whose terminal or log changed since the last run are
sent again, in batches, so 100 agents cost a few calls per refresh. Without a model (--no-llm: the
10-second clock passes) each desk keeps its last summary; a new desk, or a failed call, gets one from
the recap and the last prompt.

Output: ~/.hivey/agent-map/reports/fleet/fleet.json, read by fleet.html (Three.js, vendored), served
by serve.py, which reruns this every 5 minutes while the page is open. Python standard library only.

  fleet.py run [--no-llm] [--quick] [--model haiku]    one refresh (--quick --no-llm: the 10-second live pass)
  fleet.py open                               start the server, refresh if stale, open the page
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures as cf
import datetime as dt
import glob
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
import context_window  # noqa: E402

HOME = Path.home()
STATE = HOME / ".hivey" / "agent-map"
OUT = STATE / "reports" / "fleet"
CACHE = STATE / "fleet-cache.json"
TASK_LOG = HOME / ".hivey" / "tasks.jsonl"  # `hivey task start/done` and the hivey-task-log.py hook
LOCK = STATE / "fleet.lock"
RUN_DIR = STATE / "fleet-run"  # neutral cwd for the model calls (no CLAUDE.md, no project)

STANDARD_WINDOW = 200_000
LARGE_WINDOW = 1_000_000
SCREEN_LINES = 70
SCREEN_CHARS = 3500
BATCH = 10
STALE_SECONDS = 240  # `open` refreshes first when the data is older than this
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)")
BOX = re.compile(r"[─━│┃┌┐└┘├┤┬┴┼╭╮╯╰═║╔╗╚╝╠╣╦╩╬╌╍┄┅]+")
JOBS = HOME / ".hivey" / "jobs"  # hivey-job-creator's job files
COORDINATORS = HOME / ".hivey" / "coordinators"
JOB_BOARD = "http://127.0.0.1:42830"
CLIS = {"claude": "Claude Code", "codex": "Codex", "grok": "Grok", "agy": "Antigravity", "gemini": "Antigravity"}


def hivey_bin() -> str | None:
    exe = os.environ.get("HIVEY_BIN")
    return exe if exe and os.path.isfile(exe) else shutil.which("hivey")


INHERITED = ("HERDR_SOCKET_PATH", "HERDR_CLIENT_SOCKET_PATH", "HERDR_SESSION", "HERDR_PANE_ID", "HERDR_TAB_ID",
             "HERDR_WORKSPACE_ID", "HERDR_PANE_RUNTIME_ID")


def hv_env(sock: str | None) -> dict | None:
    """The environment that points a hivey command at one session's server (None: inherit ours)."""
    if not sock:
        return None
    env = {k: v for k, v in os.environ.items() if k not in INHERITED}
    env["HERDR_SOCKET_PATH"] = sock
    return env


def sh(cmd: list[str], timeout: int = 15, sock: str | None = None) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=hv_env(sock)).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def short(path: str | None) -> str:
    return (path or "").replace(str(HOME), "~", 1)


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- who is in the fleet

def hv_sessions(hv: str) -> list[dict]:
    """Every named hivey session: [{name, running, default, socket}] (the default one first)."""
    try:
        got = json.loads(sh([hv, "session", "list", "--json"]) or "{}").get("sessions") or []
    except (ValueError, AttributeError):
        got = []
    out = [{"name": s.get("name") or "default", "running": bool(s.get("running")), "default": bool(s.get("default")),
            "socket": s.get("socket_path"), "dir": s.get("session_dir")} for s in got if isinstance(s, dict)]
    if not out:  # an older hivey without sessions: the server we are attached to
        out = [{"name": "default", "running": True, "default": True, "socket": None}]
    out.sort(key=lambda s: (not s["default"], not s["running"], s["name"]))
    return out


def swarm_schedules(sessions: list[dict]) -> dict:
    """(hivey session, workspace id) → that swarm's schedules ([{id, at, every_secs, to, last_run, created}]), read
    from each registered swarm's <root>/.swarm/schedules.json; the cards show them as ⏰."""
    out = {}
    for hs in sessions:
        try:
            roots = json.loads((Path(hs.get("dir") or "") / "swarms.json").read_text()).get("roots") or []
        except (OSError, ValueError, AttributeError):
            continue
        for root in roots:
            try:
                man = json.loads((Path(root) / ".swarm" / "agents.json").read_text())
                got = json.loads((Path(root) / ".swarm" / "schedules.json").read_text()).get("schedules") or []
            except (OSError, ValueError, AttributeError):
                continue
            keep = [{k: x.get(k) for k in ("id", "at", "every_secs", "to", "last_run", "created")} for x in got if isinstance(x, dict)]
            if keep and man.get("workspace_id"):
                out[(hs["name"], man["workspace_id"])] = keep
    return out


def spaces(hv: str, sock: str | None = None) -> dict:
    """workspace id → {label, emoji, name, about}."""
    out = {}
    try:
        data = json.loads(sh([hv, "workspace", "list"], sock=sock) or "{}")
    except ValueError:
        return out
    for w in data.get("result", {}).get("workspaces", []):
        label = w.get("label") or w.get("workspace_id", "")
        m = re.match(r"^(\W+?)\s+(.+)$", label)
        tok = w.get("tokens") or {}
        about = " ".join(v.split("  ", 1)[-1].strip() for k, v in sorted(tok.items())
                         if k.startswith("info") and v and (v.startswith("about") or v[:1].islower() and "about" not in v
                                                            and not re.match(r"^(★|channel|running|folder|addons)\b", v)))
        out[w.get("workspace_id")] = {"label": label, "emoji": m.group(1).strip() if m else "🐝",
                                      "name": m.group(2) if m else label, "about": about.strip()[:200]}
    return out


def desks(hv: str, hs: dict | None = None) -> list[dict]:
    """One entry per agent you talk to; swarm workers/critics/scripts fold into their coordinator.
    hs: the hivey session to read (default: the one we are attached to)."""
    hs = hs or {"name": "default", "default": True, "socket": None}
    sock = hs.get("socket")
    try:
        data = json.loads(sh([hv, "agent", "list"], sock=sock) or "{}")
    except ValueError:
        return []
    agents = data.get("result", {}).get("agents", []) + sleepers(hv, hs)
    rooms = spaces(hv, sock)
    team: dict[str, list] = {}
    team_ws: dict[str, str] = {}  # swarm → the workspace its members sit in
    team_sessions: dict[str, list] = {}  # swarm → its members' conversation ids (not "outside hivey" sessions)
    for a in agents:
        tok = a.get("tokens") or {}
        if tok.get("swarm") and tok.get("role") not in (None, "master"):
            team.setdefault(tok["swarm"], []).append({"name": a.get("name") or tok.get("role"),
                                                      "role": tok.get("role"), "status": a.get("agent_status")})
            team_ws.setdefault(tok["swarm"], a.get("workspace_id", ""))
            if (a.get("agent_session") or {}).get("value"):
                team_sessions.setdefault(tok["swarm"], []).append(a["agent_session"]["value"])
    # A coordinator pane can lose its swarm/master tokens (e.g. after a session restore): its team then joins
    # the first untagged agent in the members' workspace instead of vanishing from the page.
    masters = {(a.get("tokens") or {}).get("swarm") for a in agents if (a.get("tokens") or {}).get("role") == "master"}
    adopted: dict[str, str] = {}  # pane id → swarm it leads without the tokens
    for sw, ws in team_ws.items():
        if sw in masters:
            continue
        lead = next((a for a in agents if a.get("workspace_id") == ws and not (a.get("tokens") or {}).get("swarm")), None)
        if lead and lead.get("pane_id") not in adopted:
            adopted[lead["pane_id"]] = sw
    out, per_space = [], {}
    import automode
    auto_panes = automode.auto_panes() if hs.get("default") else set()
    for a in agents:
        tok = a.get("tokens") or {}
        if tok.get("swarm") and tok.get("role") not in (None, "master"):
            if tok.get("role") != "script" and a.get("pane_id") not in auto_panes:
                out.append(member_desk(a, tok, hs, rooms))
            continue
        if a.get("pane_id") in auto_panes:  # Auto Mode's supervisor and workers: shown on their agent's card
            continue
        ws = a.get("workspace_id", "")
        room = rooms.get(ws, {"label": ws, "emoji": "🐝", "name": ws, "about": ""})
        per_space[ws] = per_space.get(ws, 0) + 1
        swarm = tok.get("swarm") or adopted.get(a.get("pane_id"))
        master = tok.get("role") == "master" or a.get("pane_id") in adopted
        name = a.get("name") or swarm or room["name"]
        if not master:
            name = f"{room['name']} · session {per_space[ws]}"
        members = team.get(swarm, []) if master else []
        sess = a.get("agent_session") or {}
        title = re.sub(r"^\W+\s*", "", a.get("title") or "")
        out.append({
            "id": a.get("pane_id") if hs.get("default") else f"{hs['name']}/{a.get('pane_id')}",
            "pane": a.get("pane_id"), "hv_session": hs["name"], "sock": sock, "workspace": ws, "space": room["name"],
            "space_label": room["label"], "emoji": room["emoji"], "about": room["about"] if master else "",
            "name": name, "role": "coordinator" if members else ("agent" if master else "session"),
            "cli": CLIS.get(a.get("agent"), a.get("agent") or "?"), "cli_id": a.get("agent"),
            "status": a.get("agent_status") or "unknown", "cwd": short(a.get("foreground_cwd") or a.get("cwd")),
            "folder": a.get("foreground_cwd") or a.get("cwd"), "session": sess.get("value"),
            "model_hint": title.rsplit("·", 1)[-1].strip() if "·" in title else "",
            "team": members, "team_working": sum(1 for m in members if m["status"] == "working"),
            "team_sessions": team_sessions.get(swarm, []) if master else [],
            "focused": bool(a.get("focused")), "queued": bool(tok.get("queued")),
            "hibernated": bool(a.get("hibernated")),
            **({"swarm": swarm} if master and swarm else {}),
        })
    for d in out:  # the only desk in a space is just the space
        if d["role"] == "session" and per_space.get(d["workspace"]) == 1:
            d["name"] = d["space"]
    # hivey: registered agents whose CLI exited stay on the page as stopped desks (opening one restarts it)
    try:
        registered = json.loads(sh([hv, "swarm", "list", "--json"], sock=sock) or "{}").get("swarms") or []
        panes = json.loads(sh([hv, "pane", "list"], sock=sock) or "{}").get("result", {}).get("panes", [])
    except (ValueError, AttributeError):
        registered, panes = [], []
    # a swarm is live while its coordinator runs (its workers alone keep running when the coordinator exits:
    # then it shows as a stopped coordinator card with its live workers under it)
    live_swarms = {(a.get("tokens") or {}).get("swarm") for a in agents
                   if (a.get("tokens") or {}).get("role") == "master"} | set(adopted.values())
    for d in stopped_desks(registered, panes, agents, live_swarms, hs, rooms):
        out.append(d)
    return out


def member_desk(a: dict, tok: dict, hs: dict, rooms: dict) -> dict:
    """A swarm worker or critic as its own desk (its card stacks under its coordinator's on the page, and its
    task under the coordinator's task). Named by its key: "pharma-assets-pipeline" is "pipeline"."""
    swarm, ws = tok["swarm"], a.get("workspace_id", "")
    room = rooms.get(ws, {"label": ws, "emoji": "🐝", "name": ws, "about": ""})
    full = a.get("name") or tok.get("role") or "?"
    key = full[len(swarm) + 1:] if full.startswith(swarm + "-") else full
    sess = a.get("agent_session") or {}
    title = re.sub(r"^\W+\s*", "", a.get("title") or "")
    return {
        "id": a.get("pane_id") if hs.get("default") else f"{hs['name']}/{a.get('pane_id')}",
        "pane": a.get("pane_id"), "hv_session": hs["name"], "sock": hs.get("socket"), "workspace": ws,
        "space": room["name"], "space_label": room["label"], "emoji": room["emoji"], "about": "",
        "name": key, "role": "member", "swarm": swarm, "agent_key": key, "swarm_role": tok.get("role"),
        "cli": CLIS.get(a.get("agent"), a.get("agent") or "?"), "cli_id": a.get("agent"),
        "status": a.get("agent_status") or "unknown", "cwd": short(a.get("foreground_cwd") or a.get("cwd")),
        "folder": a.get("foreground_cwd") or a.get("cwd"), "session": sess.get("value"),
        "model_hint": title.rsplit("·", 1)[-1].strip() if "·" in title else "",
        "team": [], "team_working": 0, "focused": bool(a.get("focused")), "queued": bool(tok.get("queued")),
        "hibernated": bool(a.get("hibernated")),
    }


def _real(path: str | None) -> str:
    return os.path.realpath(os.path.expanduser(path)) if path else ""


def stopped_desks(registered: list, panes: list, agents: list, live_swarms: set, hs: dict, rooms: dict) -> list[dict]:
    """A registered agent (a solo agent, or a swarm's coordinator) whose CLI is not running in this session:
    its pane went back to a bare shell (the CLI exited) or is gone. `hivey agent list` skips it, so without
    this desk it vanished from the page. Pure (inputs: `swarm list --json`, `pane list`, `agent list`).

    Never trust `swarm list`'s "gone" or the manifest's pane id: manifests are per folder and shared by every
    hivey session, so a recorded pane id can be stale or belong to another agent (founder-playbook recorded
    wM:p1 while it sat in wB:p1 of session jose, 2026-12-04). A swarm counts as live when its coordinator runs
    (live_swarms: master token or adopted) or an agent works in its root folder; only otherwise is it stopped.
    Its workers may still run: they stack under this stopped coordinator card."""
    live_folders = {_real(a.get("foreground_cwd") or a.get("cwd")) for a in agents}
    out = []
    for s in registered:
        if not isinstance(s, dict) or not s.get("slug") or s.get("slug") in live_swarms:
            continue
        root = _real(s.get("root"))
        if not root or root in live_folders:
            continue
        members = [a for a in s.get("agents") or [] if isinstance(a, dict)]
        master = next((a for a in members if a.get("role") == "master"), None)
        if not master:
            continue
        # its pane: a bare shell in its folder (never an addon's: a stopped slack relay is a shell there too)
        free = [p for p in panes if _real(p.get("cwd")) == root and not p.get("agent") and not (p.get("label") or "").strip()
                and (p.get("tokens") or {}).get("role") != "script"]
        pane = next((p for p in free if p.get("pane_id") == master.get("pane_id")), free[0] if free else None)
        pane_id = (pane or {}).get("pane_id") or ""
        ws = (pane or {}).get("workspace_id") or ""
        room = rooms.get(ws) or {"label": s["slug"], "emoji": "🐝", "name": s["slug"], "about": ""}
        team = [{"name": a.get("key"), "role": a.get("role"), "status": "idle"}
                for a in members if a.get("role") not in ("master", "script")]
        prefix = "" if hs.get("default") else f"{hs['name']}/"
        kind = master.get("kind") or "claude"
        out.append({
            "id": f"{prefix}{pane_id}" if pane_id else f"{prefix}stopped/{s['slug']}",
            "pane": pane_id, "hv_session": hs["name"], "sock": hs.get("socket"), "workspace": ws,
            "space": room["name"], "space_label": room["label"], "emoji": room["emoji"],
            "about": (s.get("profile") or {}).get("description", "")[:200],
            "name": s["slug"] if team else (master.get("key") or s["slug"]),
            "role": "coordinator" if team else "agent", "cli": CLIS.get(kind, kind), "cli_id": kind,
            "status": "idle", "cwd": short(s.get("root")), "folder": s.get("root"), "session": None,
            "model_hint": master.get("model") or "", "team": team, "team_working": 0, "team_sessions": [],
            "focused": False, "queued": bool(master.get("queued")), "hibernated": True,
            "stopped": True, "swarm": s["slug"], "agent_key": master.get("key"),
        })
    return out


def sleepers(hv: str, hs: dict) -> list[dict]:
    """Agents hivey hibernated (stopped while idle to free memory; pane and conversation kept), shaped like
    `hivey agent list` entries so they stay on the page as paused desks. Listed in <session dir>/hibernated.json."""
    try:
        saved = json.loads((Path(hs.get("dir") or HOME / ".config/hivey") / "hibernated.json").read_text()).get("sleepers") or {}
        panes = {p.get("pane_id"): p for p in
                 json.loads(sh([hv, "pane", "list"], sock=hs.get("socket")) or "{}").get("result", {}).get("panes", [])}
    except (OSError, ValueError, AttributeError):
        return []
    out = []
    for pane_id, z in saved.items():
        p = panes.get(pane_id)
        if not isinstance(z, dict) or not p:  # its pane was closed since
            continue
        argv = z.get("argv") or []
        resume = argv[argv.index("--resume") + 1] if "--resume" in argv[:-1] else None
        out.append({**p, "agent": z.get("agent") or "claude", "agent_status": "idle", "hibernated": True,
                    "agent_session": {"value": resume} if resume else {}})
    return out


def asleep_desks(hs: dict) -> list[dict]:
    """The agents of a stopped hivey session, from the layout it saved (session.json): they sit powered down
    at their desks; their context and last work still come from their session logs."""
    try:
        path = Path(hs.get("dir") or "") / "session.json"
        saved = json.loads(path.read_text())
        stopped_at = dt.datetime.fromtimestamp(path.stat().st_mtime, dt.timezone.utc).isoformat(timespec="seconds")
    except (OSError, ValueError, TypeError):
        return []
    out = []
    for w in saved.get("workspaces") or []:
        if not isinstance(w, dict):
            continue
        ws, label = w.get("id", ""), w.get("custom_name") or w.get("id", "")
        m = re.match(r"^(\W+?)\s+(.+)$", label)
        emoji, space = (m.group(1).strip(), m.group(2)) if m else ("🐝", label)
        panes = [(pid, p) for t in w.get("tabs") or [] for pid, p in (t.get("panes") or {}).items()
                 if isinstance(p, dict) and (p.get("agent_session") or {}).get("value")]
        leads = [x for x in panes if not x[1].get("managed_agent_kind")] or panes[:1]
        crew = [x for x in panes if x not in leads]
        for n, (pid, p) in enumerate(leads, 1):
            sess = p["agent_session"]
            members = [{"name": c.get("agent_name") or f"pane {cid}", "role": (c.get("agent_name") or "").rsplit("-", 1)[-1] or "worker",
                        "status": "idle"} for cid, c in crew] if n == 1 else []
            name = p.get("agent_name") or (space if len(leads) == 1 else f"{space} · session {n}")
            pane = f"{ws}:p{pid}"
            out.append({
                "id": f"{hs['name']}/{pane}", "pane": pane, "hv_session": hs["name"], "sock": None, "asleep": True,
                "stopped_at": stopped_at, "workspace": f"{hs['name']}/{ws}", "space": space, "space_label": label, "emoji": emoji, "about": "",
                "name": name, "role": "coordinator" if members else "agent",
                "cli": CLIS.get(sess.get("agent"), sess.get("agent") or "?"), "cli_id": sess.get("agent"),
                "status": "idle", "cwd": short(p.get("cwd")), "folder": p.get("cwd"), "session": sess.get("value"),
                "model_hint": "", "team": members, "team_working": 0, "focused": False, "queued": False,
            })
    return out


# ---------------------------------------------------------------- its wiki: newest pages and log entries

WIKI_SKIP = {"raw", ".obsidian", ".trash", ".git", "node_modules", "assets", "attachments", "templates", "_templates"}
WIKI_META = {"log.md", "index.md", "claude.md", "agents.md", "ingest-ledger.md", "readme.md"}
# raw/ holds sources, but also the final reports of research runs (the research skill's merged.md):
# those count as reports, the drafts and inputs next to them don't.
RAW_REPORT = re.compile(r"(^merged\.md$|report)", re.I)
RAW_DRAFT = {"claude-report.md"}


def is_raw_report(name: str) -> bool:
    return bool(RAW_REPORT.search(name)) and name.lower() not in RAW_DRAFT


def obsidian_vaults() -> list[str]:
    """Folders Obsidian knows as vaults (pages inside them open with obsidian://open)."""
    try:
        got = json.loads((HOME / "Library/Application Support/obsidian/obsidian.json").read_text())
        return [os.path.realpath(v["path"]) for v in (got.get("vaults") or {}).values() if v.get("path")]
    except (OSError, ValueError, AttributeError, TypeError):
        return []


def wiki_dir(folder: str | None, space: str = "") -> Path | None:
    """The agent's or swarm's own wiki: a `<name>-wiki/` folder in its folder (or the folder itself); when its
    terminal sits one level up (~/swarms), the folder named after its space."""
    bases = [Path(folder)] if folder and os.path.isdir(folder) else []
    if space and re.fullmatch(r"[\w.-]{1,64}", space):
        bases += [b / space for b in bases] + [HOME / "agents" / space, HOME / "swarms" / space]
    for base in bases:
        if not base.is_dir():
            continue
        for cand in [base] + sorted(base.glob("*-wiki")):
            if cand.is_dir() and cand.name.endswith("-wiki") and any((cand / n).exists() for n in ("index.md", "log.md", "wiki")):
                return cand
    return None


REPORT_PATH = re.compile(r"(^|/)(reports?|daily|briefs?|raw)/", re.I)


def is_report_path(rel: str) -> bool:
    """A wiki page that is a report: in a reports/daily/briefs folder, a raw/ report, or a merged research
    report (the hivey app's favorites.ts isReport says the same)."""
    rel = rel.replace(os.sep, "/")
    return bool(REPORT_PATH.search(rel)) or rel.lower().endswith("/merged.md") or rel.lower() == "merged.md"


def wiki_entry(root: Path, mtime: float, p: str) -> dict:
    """One wiki page for the fleet: its path in the wiki, title (its # heading or front matter title), folder and time."""
    title = Path(p).stem.replace("-", " ")
    if title.lower() == "merged":
        title = Path(p).parent.name.replace("-", " ")
    try:
        with open(p, encoding="utf-8", errors="replace") as fh:
            head = fh.read(4000)
        h1 = re.search(r"^# (.+)$", head, re.M)
        fm = re.match(r"---\n(.*?)\n---", head, re.S)
        tm = fm and re.search(r"^title:\s*[\"']?(.+?)[\"']?\s*$", fm.group(1), re.M)
        if h1 or tm:
            title = (h1 or tm).group(1).strip()
    except OSError:
        pass
    rel = os.path.relpath(p, root)
    return {"path": rel, "title": title[:120], "folder": os.path.dirname(rel),
            "at": dt.datetime.fromtimestamp(mtime, dt.timezone.utc).isoformat(timespec="seconds")}


def wiki_info(folder: str | None, vaults: list[str], space: str = "") -> dict | None:
    """The newest pages and reports the agent wrote in its wiki and its latest log entries."""
    root = wiki_dir(folder, space)
    if not root:
        return None
    pages, reports, seen = [], [], 0
    raw = root / "raw"
    for dirpath, dirnames, filenames in os.walk(root):
        in_raw = dirpath == str(raw) or dirpath.startswith(str(raw) + os.sep)
        dirnames[:] = [d for d in dirnames if not d.startswith(".")
                       and (d.lower() not in WIKI_SKIP or (d == "raw" and dirpath == str(root)))]
        for f in filenames:
            if not f.endswith(".md") or f.lower() in WIKI_META or f.endswith(".excalidraw.md"):
                continue
            if in_raw and not is_raw_report(f):
                continue
            seen += 1
            p = os.path.join(dirpath, f)
            try:
                (reports if in_raw else pages).append((os.path.getmtime(p), p))
            except OSError:
                pass
        if seen > 20000:
            break
    newest = sorted(pages + reports, reverse=True)
    recent = [wiki_entry(root, mtime, p) for mtime, p in newest[:8]]
    # its newest reports on their own: a report must not drop off when later pages change (📊 in the hivey app)
    # (stops at the 5th, and reuses the pages already read for recent)
    known = {e["path"]: e for e in recent}
    report_list = []
    for mtime, p in newest:
        rel = os.path.relpath(p, root)
        if is_report_path(rel):
            report_list.append(known.get(rel) or wiki_entry(root, mtime, p))
            if len(report_list) == 5:
                break
    log = []
    for lp in (root / "log.md", root / "wiki" / "log.md"):
        try:
            text = lp.read_text(errors="replace")[-20000:]
        except OSError:
            continue
        for m in re.finditer(r"^## \[([^\]]+)\]\s*(.+)$", text, re.M):
            log.append({"date": m.group(1).strip(), "what": m.group(2).strip()[:140]})
        log = log[-5:][::-1]
        break
    real = os.path.realpath(root)
    vault = next((v for v in vaults if real == v or real.startswith(v + os.sep)), None)
    return {"dir": str(root), "short": short(str(root)), "vault": bool(vault), "pages": len(pages),
            "recent": recent, "reports": report_list, "log": log}


# ---------------------------------------------------------------- what each one shows

def screen(hv: str, pane: str, sock: str | None = None) -> str:
    """The bottom of the pane's terminal, cleaned for reading (no colors, no box lines, no blank runs)."""
    raw = sh([hv, "pane", "read", pane, "--source", "recent", "--lines", str(SCREEN_LINES)], timeout=10, sock=sock)
    lines = []
    for line in ANSI.sub("", raw).splitlines():
        line = BOX.sub(" ", line).rstrip()
        line = re.sub(r"\s{3,}", "  ", line)
        if line.strip() or (lines and lines[-1]):
            lines.append(line)
    text = "\n".join(lines).strip()
    return text[-SCREEN_CHARS:]


def transcript_of(session: str | None, cli: str | None) -> Path | None:
    if not session or cli != "claude" or not re.fullmatch(r"[\w-]{8,80}", session):
        return None
    hits = glob.glob(str(HOME / ".claude/projects" / "*" / f"{session}.jsonl"))
    return Path(max(hits, key=os.path.getmtime)) if hits else None


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return ""


def tool_line(c: dict) -> str:
    inp = c.get("input") or {}
    arg = inp.get("description") or inp.get("command") or inp.get("file_path") or inp.get("pattern") \
        or inp.get("prompt") or inp.get("url") or ""
    return f"{c.get('name')}: {str(arg)[:110]}"


def typed_by_you(text: str) -> str:
    """The prompt you wrote (in its terminal, or from Slack through the bus), or "" for a bus message from
    another agent, a scheduled check or an interrupt marker."""
    if text.startswith("[Request interrupted"):
        return ""
    if not text.startswith("[hivey"):
        return text
    m = re.search(r"(?:^\[hivey\] |\n\d+\. )from human\b[^:]*:\s*(.+)", text)  # one message, or a digest
    return m.group(1).split("\n")[0].strip() if m else ""


def session_log(path: Path | None) -> dict:
    """Context size, model, last prompt, recap, last replies and tools from the tail of a transcript."""
    if not path:
        return {}
    try:
        size = path.stat().st_size
        with open(path, "rb") as fh:
            fh.seek(max(0, size - 1_500_000))
            tail = fh.read().decode("utf-8", "replace").splitlines()[1:]
    except OSError:
        return {}
    info = {"log": short(str(path)), "context": 0, "model": "", "last_prompt": "", "recap": "", "replies": [],
            "tools": [], "prompts": [], "last_activity": None, "started": None, "uuid": "",
            "you_at": None, "you_said": "", "you_first_at": None, "you_prompts": []}
    for line in tail:
        try:
            d = json.loads(line)
        except ValueError:
            continue
        kind = d.get("type")
        ts = d.get("timestamp")
        if kind == "last-prompt":
            info["last_prompt"] = (d.get("lastPrompt") or "")[:400]
            continue
        if kind == "system" and d.get("subtype") == "compact_boundary":
            # /compact (or auto-compact) shrank the context; until the next reply this is its size
            meta = d.get("compactMetadata") if isinstance(d.get("compactMetadata"), dict) else {}
            if meta.get("postTokens"):
                info["context"] = int(meta["postTokens"])
            info["compacted_at"] = d.get("timestamp")
            continue
        if kind == "system" and d.get("subtype") == "away_summary":
            info["recap"] = re.sub(r"\n+DONE:.*$", "", d.get("content") or "", flags=re.S).strip()[:600]
            continue
        msg = d.get("message") or {}
        if kind == "assistant":
            u = msg.get("usage") or {}
            if u and msg.get("model") != "<synthetic>":
                info["context"] = (u.get("input_tokens", 0) or 0) + (u.get("cache_read_input_tokens", 0) or 0) \
                    + (u.get("cache_creation_input_tokens", 0) or 0)
                info["model"] = msg.get("model", "") or info["model"]
            for c in msg.get("content") or []:
                if not isinstance(c, dict):
                    continue
                if c.get("type") == "text" and c.get("text", "").strip():
                    info["replies"].append(c["text"].strip()[:700])
                elif c.get("type") == "tool_use":
                    info["tools"].append(tool_line(c))
        elif kind == "user" and not d.get("isMeta"):
            t = text_of(msg.get("content")).strip()
            if t and not t.startswith("<") and "tool_result" not in t:
                info["prompts"].append(t[:300])
                said = typed_by_you(t) if ts and not d.get("isCompactSummary") else ""
                if said:  # the Tasks tab: what you asked, and when
                    info["you_at"], info["you_said"] = ts, said[:300]
                    info["you_prompts"] = (info["you_prompts"] + [said[:200]])[-6:]
                    info["you_first_at"] = info["you_first_at"] or ts
        if kind in ("assistant", "user") and ts:
            info["last_activity"] = ts
            info["started"] = info["started"] or ts
            info["uuid"] = d.get("uuid", "")
    if not info["you_at"] and info["last_prompt"] and typed_by_you(info["last_prompt"]):
        # your prompt is older than the tail read here (a pasted image can fill it): its last activity stands in
        info["you_at"] = info["you_first_at"] = info["last_activity"]
        info["you_said"] = typed_by_you(info["last_prompt"])[:300]
    info["replies"] = info["replies"][-4:]
    info["tools"] = info["tools"][-8:]
    info["prompts"] = info["prompts"][-3:]
    return info


def window_for(desk: dict, ctx: int) -> int:
    folder = Path(desk["folder"]) if desk.get("folder") and os.path.isdir(desk["folder"]) else None
    w = LARGE_WINDOW if context_window.window(folder) == context_window.LARGE else STANDARD_WINDOW
    model = (desk.get("model") or "").lower()
    if "sonnet" in model or "haiku" in model:
        w = STANDARD_WINDOW if ctx <= STANDARD_WINDOW else LARGE_WINDOW
    return LARGE_WINDOW if ctx > w else w


# ---------------------------------------------------------------- the summaries

PROMPT = """You are the receptionist of a fleet of AI coding agents. For each agent below you get its
status, its terminal screen (bottom of the screen = now) and, for Claude Code agents, facts from its session
log. Write what a busy manager needs at a glance. Plain words, no jargon, no markdown.

Return ONLY a JSON array, one object per agent, same ids, with these keys:
  "id": the agent id as given
  "job": its current job in 3-9 words (what it is working on now, or the last thing if idle)
  "task": the task the human is doing with it, as a title of 2-6 words naming its subject, read from all of
          the human's requests and the recap (e.g. "Fix last night's failing jobs", "Delete old Baserow
          databases"). Name the thing being worked on: never echo a short reply such as "yes", "queue them",
          "check again" or "push it". "" when no human request is given
  "work": "coding" when that task is about software: writing, fixing, building, testing, reviewing or
          deploying code, apps, sites, scripts or infrastructure; "other" for everything else (research,
          analysis, writing content, marketing, planning, data gathering)
  "bubble": one sentence it would say, first person, max 90 characters, may start with one fitting emoji
  "done": up to 3 short things it achieved in this session (max 60 characters each), newest first
  "next": what happens next or what it waits for, max 80 characters ("" if nothing)
  "needs_you": only if it is stuck until the human answers: a permission prompt on screen, or its last reply
               ends with a direct question or choice it cannot go on without. Then what to answer, max 80
               characters. Otherwise "": a finished task is not a need, even when the reply offers optional
               follow-ups ("set X to Valid if you want it published", "tell me if you want Y") or ends with
               "DONE:"; put such optional follow-ups in "next" instead
  "advice": "keep", "compact" or "clear" for its conversation. compact = the context is large (over ~60%)
            and the work continues; clear = the task is finished and the next task is unrelated or the
            context is large and stale; keep otherwise. Never clear while it is working or waiting for you.
  "advice_why": max 70 characters

Agents:
"""


def fingerprint(desk: dict) -> str:
    key = json.dumps([desk["status"], desk.get("screen", "")[-1500:], desk.get("log_uuid", "")])
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def brief(desk: dict) -> str:
    parts = [f"### id={desk['id']}  name={desk['name']}  cli={desk['cli']}  status={desk['status']}"
             f"  context={desk['context_pct']}% of {desk['window'] // 1000}k"]
    if desk.get("about"):
        parts.append(f"about: {desk['about']}")
    if desk["team"]:
        parts.append("swarm team: " + ", ".join(f"{m['name']} ({m['status']})" for m in desk["team"]))
    log = desk.get("_log") or {}
    if log.get("recap"):
        parts.append(f"session recap: {log['recap']}")
    if log.get("last_prompt"):
        parts.append(f"human's last prompt: {log['last_prompt']}")
    if log.get("you_prompts"):
        parts.append("human's own requests, oldest first: " + " || ".join(log["you_prompts"]))
    for r in log.get("replies", [])[-2:]:
        parts.append(f"agent said: {r[:400]}")
    if log.get("tools"):
        parts.append("recent tools: " + " | ".join(log["tools"][-5:]))
    parts.append("terminal (bottom = now):\n" + (desk.get("screen") or "(empty)")[-2200:])
    return "\n".join(parts)


def claude_token() -> str | None:
    try:
        import report  # the nightly's long-lived login, when one is set
        RUN_DIR.mkdir(parents=True, exist_ok=True)
        return report.claude_token(RUN_DIR)
    except Exception:  # noqa: BLE001 - the normal login is fine
        return None


def ask_model(batch: list[dict], model: str, token: str | None) -> list[dict]:
    claude = shutil.which("claude") or str(HOME / ".local/bin/claude")
    prompt = PROMPT + "\n\n".join(brief(d) for d in batch)
    env = dict(os.environ)
    for k in list(env):
        if k.startswith(("HERDR_", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT")):
            env.pop(k)
    if token:
        env["CLAUDE_CODE_OAUTH_TOKEN"] = token
    RUN_DIR.mkdir(parents=True, exist_ok=True)
    p = subprocess.run([claude, "-p", "--model", model, "--tools", "", "--setting-sources", "",
                        "--strict-mcp-config", "--no-session-persistence", "--output-format", "text"],
                       input=prompt, cwd=RUN_DIR, capture_output=True, text=True, timeout=240, env=env)
    m = re.search(r"\[.*\]", p.stdout, re.S)
    if p.returncode != 0 or not m:
        raise RuntimeError((p.stderr or p.stdout).strip()[-300:] or f"exit {p.returncode}")
    return [x for x in json.loads(m.group(0)) if isinstance(x, dict) and x.get("id")]


def first_sentence(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    m = re.match(r"(.+?[.!?])(\s|$)", text)
    s = m.group(1) if m else text
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def fallback(desk: dict) -> dict:
    """A summary without a model: the recap, the last prompt and the last reply."""
    log = desk.get("_log") or {}
    scr = desk.get("screen", "")
    needs = ""
    if desk["status"] == "blocked":
        q = re.findall(r"(Do you want[^\n]*|[^\n]*\?\s*$)", scr, re.M)
        needs = first_sentence(q[-1], 80) if q else "it is waiting for you in its terminal"
    reply = log.get("replies", [""])[-1] if log.get("replies") else ""
    lines = [ln.strip() for ln in scr.splitlines() if len(ln.strip()) > 20]
    return {
        "job": first_sentence(log.get("last_prompt") or (lines[-1] if lines else desk["name"]), 60),
        "task": "",  # _run keeps the last title the model wrote; your raw words make a poor title
        "bubble": first_sentence(log.get("recap") or reply or (lines[-1] if lines else "…"), 90),
        "done": [], "next": "", "needs_you": needs,
        "advice": "compact" if desk["context_pct"] >= 70 and desk["status"] not in ("working", "blocked") else "keep",
        "advice_why": f"context at {desk['context_pct']}%" if desk["context_pct"] >= 70 else "",
        "by": "fallback",
    }


def finished(desk: dict) -> bool:
    """Its last reply reports the task done (hivey briefs end a finished turn with a `DONE:` line)."""
    reply = ((desk.get("_log") or {}).get("replies") or [""])[-1]
    tail = "\n".join(desk.get("screen", "").splitlines()[-25:])  # replies are cut at 700 characters
    return any(re.search(r"^[\s●⏺]*DONE:", t, re.M) for t in (reply, tail))


def clean_summary(s: dict) -> dict:
    out = {k: str(s.get(k) or "")[:limit] for k, limit in
           (("job", 80), ("task", 60), ("bubble", 110), ("next", 100), ("needs_you", 100), ("advice_why", 90))}
    out["done"] = [str(x)[:80] for x in (s.get("done") or []) if x][:3]
    out["advice"] = s.get("advice") if s.get("advice") in ("keep", "compact", "clear") else "keep"
    if s.get("work") in ("coding", "other"):
        out["work"] = s["work"]
    return out


# words that mark a task as software work, for the coding wall when no model said (fallback summaries)
CODE_WORDS = re.compile(
    r"\b(code|coding|bug|fix|fixes|refactor|deploy|deployed|build|compile|test|tests|commit|push|merge|"
    r"pull request|pr|api|endpoint|frontend|backend|database|schema|migration|script|function|repo|"
    r"rust|python|typescript|javascript|react|next\.?js|css|html|swift|vercel|docker|ci|lint)\b", re.I)


def work_of(summary: dict, desk: dict) -> str:
    """"coding" or "other": the model's word, else a guess from the task's words."""
    if summary.get("work") in ("coding", "other"):
        return summary["work"]
    text = " ".join([summary.get("task", ""), summary.get("job", ""),
                     (desk.get("_log") or {}).get("last_prompt", "") or ""])
    return "coding" if len(CODE_WORDS.findall(text)) >= 2 else "other"


# ---------------------------------------------------------------- one refresh

CLAUDE_MD_LIMIT = 40_000  # Claude Code warns when one instruction file is longer (in JS string length)


def claude_md_info(folder: str | None) -> dict | None:
    """The size of the CLAUDE.md in an agent's folder, counted like Claude Code (UTF-16 units)."""
    if not folder:
        return None
    path = Path(folder) / "CLAUDE.md"
    try:
        text = path.read_text(errors="replace")
    except OSError:
        return None
    chars = len(text.encode("utf-16-le")) // 2
    return {"chars": chars, "limit": CLAUDE_MD_LIMIT, "over": chars > CLAUDE_MD_LIMIT, "path": str(path)}


def job_files() -> list[dict]:
    """hivey-job-creator's jobs (~/.hivey/jobs/<name>.json), newest first."""
    out = []
    for p in sorted(JOBS.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            job = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(job, dict) and isinstance(job.get("issues"), dict) and job.get("name"):
            out.append(job)
    return out


def jobs_for(folder: str | None, jobs: list[dict]) -> list[dict]:
    """The jobs an agent coordinates (its folder is ~/.hivey/coordinators/<slug>) or works in
    (its folder is the job's repo): name, progress and the job board's link. Finished jobs show
    only for a day."""
    if not folder:
        return []
    real = os.path.realpath(folder)
    slug = Path(real).name if Path(real).parent == Path(os.path.realpath(COORDINATORS)) else None
    out = []
    for job in jobs:
        repo = os.path.realpath(job.get("repo") or "/nonexistent")
        if not ((slug and job.get("coordinator") == slug) or real == repo or real.startswith(repo + os.sep)):
            continue
        done = str(job.get("finished") or "")
        if done:
            try:
                if time.time() - dt.datetime.fromisoformat(done).timestamp() > 86400:
                    continue
            except ValueError:
                continue
        issues = job["issues"].values()
        project = Path(job.get("repo", "")).name
        out.append({"name": job["name"], "project": project, "total": len(job["issues"]),
                    "merged": sum(1 for e in issues if e.get("status") == "merged"),
                    "running": sum(1 for e in issues if e.get("status") not in ("planned", "merged")),
                    "finished": bool(done),
                    "url": f"{JOB_BOARD}/{job['name']}/?project={project}"})
    return out


OUTSIDE_STATUS = {"busy": "working", "idle": "idle", "waiting": "blocked"}


def outside_desks(known: set) -> list[dict]:
    """Interactive Claude Code sessions running outside hivey (a plain Terminal or iTerm tab, an IDE), from the
    file Claude Code keeps per running session in ~/.claude/sessions/<pid>.json. Sessions hivey runs are left
    out (known: the conversation ids already on the page; a handed-off hivey server is no longer their parent)."""
    try:
        rows = subprocess.run(["ps", "-axo", "pid=,tty="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    ttys = dict(line.split(None, 1) for line in rows.splitlines() if len(line.split()) == 2)
    out = []
    for f in sorted(glob.glob(str(HOME / ".claude/sessions/*.json"))):
        try:
            s = json.loads(Path(f).read_text())
            pid = int(s["pid"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if str(pid) not in ttys or s.get("kind") != "interactive" or s.get("sessionId") in known \
                or s.get("entrypoint", "cli") != "cli":  # sdk-cli: a helper another program started, not yours
            continue
        folder = s.get("cwd") or ""
        tty = ttys[str(pid)].strip()
        out.append({
            "id": f"outside/{pid}", "pane": "", "pid": pid, "tty": "" if tty in ("?", "??") else f"/dev/{tty}",
            "hv_session": "", "sock": None, "outside": True, "workspace": "outside", "space": "outside hivey",
            "space_label": "🖥 outside hivey", "emoji": "🖥", "about": "",
            "name": f"{Path(folder).name or folder} (outside hivey)", "role": "session",
            "cli": "Claude Code", "cli_id": "claude", "status": OUTSIDE_STATUS.get(s.get("status"), "idle"),
            "cwd": short(folder), "folder": folder, "session": s.get("sessionId"), "model_hint": "",
            "team": [], "team_working": 0, "focused": False, "queued": False, "hibernated": False,
        })
    return out


SUPERAPP_DESKS = HOME / ".hivey/superapp/desks.json"


def pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError, TypeError):
        return False


def superapp_desks(known: set) -> list[dict]:
    """The chats of superapp, hivey's desktop app (Claude Code and ChatGPT chats), from the list it publishes
    in ~/.hivey/superapp/desks.json. Each shows as an agent in a "superapp" space and, once you wrote to it,
    as a task; opening one inside superapp shows that chat. A chat is only working while superapp runs."""
    try:
        data = json.loads(SUPERAPP_DESKS.read_text())
        rows = data["desks"]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    running = pid_alive(data.get("pid"))
    out = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict) or not r.get("id") or r.get("kind") not in ("claude", "chatgpt"):
            continue
        claude = r["kind"] == "claude"
        session = r.get("session") if claude else None
        if session and session in known:
            continue
        status = "working" if r.get("busy") and running else "done" if r.get("done") else "idle"
        said, answer = str(r.get("you_said") or ""), str(r.get("answer") or "")
        folder = os.path.expanduser(str(r.get("cwd") or "")) if claude else ""
        out.append({
            "id": str(r["id"]), "pane": "", "pid": None, "tty": "", "hv_session": "", "sock": None,
            "outside": True, "superapp": {"kind": r["kind"], "chat": str(r.get("chat") or "")},
            "workspace": "superapp", "space": "superapp", "space_label": "✨ hivey app",
            "emoji": "✳️" if claude else "💬", "about": "",
            "name": str(r.get("title") or "chat")[:80], "role": "session",
            "cli": "Claude Code" if claude else "ChatGPT", "cli_id": "claude" if claude else "chatgpt",
            "status": status, "cwd": short(folder) if folder else "ChatGPT app", "folder": folder,
            "session": session, "model_hint": str(r.get("model") or ""),
            "team": [], "team_working": 0, "focused": False, "queued": False, "hibernated": False,
            # stands in for the session log (ChatGPT has none; a Claude chat's own log wins when found)
            "_sa_log": {"last_prompt": said, "you_prompts": [said] if said else [], "replies": [answer] if answer else [],
                        "you_at": r.get("you_at"), "you_said": said[:300], "you_first_at": r.get("you_first_at"),
                        "last_activity": r.get("last_activity"), "started": r.get("you_first_at"),
                        "model": str(r.get("model") or ""), "log": answer[:1500]},
            "screen": answer[-2200:],
        })
    return out


# ---------------------------------------------------------------- the task log

def task_log(limit_bytes: int = 600_000) -> list[dict]:
    """The newest lines of ~/.hivey/tasks.jsonl, oldest first: agents' `hivey task start "<title>"` and
    `hivey task done` lines, and the hook's `prompt` and `stop` lines."""
    try:
        size = TASK_LOG.stat().st_size
        with open(TASK_LOG, "rb") as fh:
            fh.seek(max(0, size - limit_bytes))
            lines = fh.read().decode("utf-8", "replace").splitlines()[1 if size > limit_bytes else 0:]
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict) and e.get("ts") and e.get("event"):
            out.append(e)
    return out


def log_line_of(desk: dict, e: dict) -> bool:
    """This task-log line was written by this desk's agent: by Claude session, or for lines without one
    (Codex, Grok, agy) by pane within the same hivey session."""
    if e.get("session"):
        return bool(desk.get("session")) and e["session"] == desk["session"]
    hvs = "" if desk.get("hv_session") in (None, "default") else desk["hv_session"]
    return bool(desk.get("pane")) and e.get("pane") == desk["pane"] and (e.get("hv_session") or "") in ("", hvs)


def last_prompt_at(desk: dict, entries: list[dict]) -> str:
    """When the hook last saw a prompt reach this desk's agent (yours, the bus or a schedule), or ""."""
    return next((e["ts"] for e in reversed(entries) if e["event"] == "prompt" and log_line_of(desk, e)), "")


def stale_question(summary: dict, summarized_at: str | None, prompt_at: str) -> bool:
    """A kept summary's "needs you" is out of date once the agent got a prompt after it was written: it
    was answered or the agent moved on. The live pass keeps summaries without the model, so without
    this an old question stays on the card until the next model pass."""
    if not summary.get("needs_you") or not prompt_at or not summarized_at:
        return False
    try:
        return dt.datetime.fromisoformat(prompt_at.replace("Z", "+00:00")) > \
            dt.datetime.fromisoformat(summarized_at.replace("Z", "+00:00"))
    except ValueError:
        return False


def task_of(desk: dict, entries: list[dict]) -> dict:
    """The task this desk's agent named in the log, if it still stands: {title, started, done_at, done}.
    Lines match by Claude session; lines without one (Codex, Grok, agy) by pane within the same hivey
    session. A title stops standing once the agent said done and you then asked something new: that new
    work has no title yet, so the model's guess is used until the agent names it.
    When the agent named no task (it forgot `hivey task start`), the task you last asked for still gets
    its finish from the hook: the `DONE:` words of the turn that answered your last prompt. Then the
    title is "" (the model's guess shows) and done_by is "hook"."""
    title = done = None
    you_after_done = False
    turn_you = False  # the turn under way was started by you (not the bus, a schedule or a notification)
    hook_done = None
    for e in entries:
        if not log_line_of(desk, e):
            continue
        ev = e["event"]
        if ev == "title":
            title, done, you_after_done = e, None, False
        elif ev == "done" and title:
            done, you_after_done = e, False
        elif ev == "prompt":
            turn_you = e.get("from") == "you" and not (e.get("note") or "").startswith("<task-notification>")
            if turn_you:
                hook_done = None
                if done:
                    you_after_done = True
        elif ev == "stop" and turn_you and e.get("note"):
            hook_done = e
    if title and not you_after_done:
        return {"title": title.get("title", ""), "started": title["ts"],
                "done_at": done["ts"] if done else None, "done": (done or {}).get("note", "")}
    if hook_done:
        return {"title": "", "started": None, "done_at": hook_done["ts"], "done": hook_done["note"], "done_by": "hook"}
    return {}


def collect(hv: str, sessions: list[dict] | None = None) -> list[dict]:
    """Every agent of every running hivey session (one spaceship per session on the page)."""
    import automode
    people = [d for hs in (sessions or hv_sessions(hv))
              for d in (desks(hv, hs) if hs["running"] else asleep_desks(hs))]
    known = {d.get("session") for d in people} | {x for d in people for x in d.pop("team_sessions", [])}
    people += outside_desks(known)
    people += superapp_desks(known)
    with cf.ThreadPoolExecutor(max_workers=8) as pool:
        screens = list(pool.map(lambda d: d.get("screen", "") if d.get("asleep") or d.get("outside") or d.get("stopped")
                                else screen(hv, d["pane"], d.get("sock")), people))
    vaults = obsidian_vaults()
    jobs = job_files()
    tasks = task_log()
    for d, scr in zip(people, screens):
        d["screen"] = scr
        d["jobs"] = jobs_for(d.get("folder"), jobs)
        d["wiki"] = wiki_info(d.get("folder"), vaults, d.get("space", ""))
        d["claude_md"] = claude_md_info(d.get("folder")) if d.get("cli_id") == "claude" else None
        log = session_log(transcript_of(d["session"], d["cli_id"]))
        if d.get("superapp"):  # what superapp knows fills what the log lacks (all of it for ChatGPT)
            sa = d.pop("_sa_log")
            log = {**sa, **{k: v for k, v in log.items() if v}} if log else sa
        d["_log"] = log
        d["log_uuid"] = log.get("uuid", "")
        d["model"] = log.get("model") or d["model_hint"]
        d["context"] = log.get("context", 0)
        d["window"] = window_for(d, d["context"])
        d["context_pct"] = round(100 * d["context"] / d["window"]) if d["context"] else 0
        d["last_activity"] = log.get("last_activity")
        d["session_started"] = log.get("started")
        d["log"] = log.get("log", "")
        d["last_prompt"] = log.get("last_prompt", "")
        d["you_at"] = log.get("you_at")  # the last prompt you typed to it (not bus or scheduled messages)
        d["you_said"] = log.get("you_said", "")
        d["you_first_at"] = log.get("you_first_at")
        d["recap"] = log.get("recap", "")
        d["compacted_at"] = log.get("compacted_at")
        d["auto"] = automode.summary(d["id"])
        d["task_log"] = task_of(d, tasks)
        d["_prompt_at"] = last_prompt_at(d, tasks)
    return people


def run(model: str = "haiku", use_llm: bool = True, quick: bool = False) -> int:
    import serve
    serve.migrate_legacy()
    hv = hivey_bin()
    if not hv:
        print("fleet: hivey not found", file=sys.stderr)
        return 1
    STATE.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
    except FileExistsError:
        if use_llm and not quick and time.time() - LOCK.stat().st_mtime < 15:  # a clock pass: done in a second
            time.sleep(1)
            return run(model, use_llm, quick)
        if time.time() - LOCK.stat().st_mtime < 600:
            print("fleet: a refresh is already running")
            return 0
        LOCK.unlink(missing_ok=True)
        return run(model, use_llm, quick)
    try:
        return _run(hv, model, use_llm, quick)
    finally:
        LOCK.unlink(missing_ok=True)


def _run(hv: str, model: str, use_llm: bool, quick: bool = False) -> int:
    """quick: the live pass (every 10 s, without the model). Status, context and screen are fresh; a desk whose terminal moved
    but whose status did not keeps its last summary (re-summarized at the next full pass), and only
    desks whose status changed (blocked -> working, working -> done...) are sent to the model now."""
    start = time.time()
    sessions = hv_sessions(hv)
    people = collect(hv, sessions)
    sched = swarm_schedules(sessions)
    for d in people:  # the swarm's schedules go on its master's card (not on its extra sessions)
        got = sched.get((d.get("hv_session"), d.get("workspace"))) if d.get("role") not in ("session", "member") else None
        if got:
            d["schedules"] = got
    try:
        cache = json.loads(CACHE.read_text())
    except (OSError, ValueError):
        cache = {}
    todo, error, stale = [], "", {}
    for d in people:
        d["fp"] = fingerprint(d)
        hit = cache.get(d["id"])
        if d.get("asleep") and not d["log_uuid"]:  # stopped, and its session log is gone: nothing to summarize
            day = dt.datetime.fromisoformat(d["stopped_at"]).astimezone().strftime("%b %-d")
            crew = f" with {len(d['team'])} teammates" if d["team"] else ""
            d["summary"] = {"job": f"Session {d['hv_session']} stopped", "bubble": f"💤 Asleep since {day}{crew}. Click to start session {d['hv_session']}.",
                            "next": f"Start session {d['hv_session']} to wake it", "needs_you": "", "done": [],
                            "advice": "keep", "advice_why": "its session is stopped", "by": "stopped"}
            d["summarized_at"] = d["stopped_at"]
        elif d.get("stopped"):  # hivey: its CLI exited; nothing runs to summarize
            d["summary"] = {"job": "Stopped: it is not running", "bubble": "💤 Stopped. Click to start it again, continuing its conversation.",
                            "next": "Open it to start it again", "needs_you": "", "done": [],
                            "advice": "keep", "advice_why": "it is not running", "by": "stopped"}
            d["summarized_at"] = now_iso()
        elif hit and hit.get("fp") == d["fp"] and (hit.get("by") != "fallback" or not use_llm) \
                and (hit.get("you_at") == d.get("you_at") or not use_llm):  # a new prompt of yours: a new task title
            d["summary"] = hit["summary"]
            d["summarized_at"] = hit.get("at")
        elif not use_llm and hit and hit.get("summary"):  # no model this pass (the clock, or the write before the model's): keep its last summary
            d["summary"] = hit["summary"]
            d["summarized_at"] = hit.get("at")
            stale[d["id"]] = hit
        elif quick and hit and hit.get("status", d["status"]) == d["status"] and hit.get("by") != "fallback" \
                and hit.get("you_at") == d.get("you_at"):
            d["summary"] = hit["summary"]
            d["summarized_at"] = hit.get("at")
            stale[d["id"]] = hit  # keep its old fingerprint so the next full pass re-summarizes it
        else:
            todo.append(d)
    if todo and use_llm:
        # the page gets fresh status, screens, context and tasks now (under a second, no model); the
        # model's summaries of the changed desks follow in a second write when its calls return
        _run(hv, model, False, quick)
        token = claude_token()
        batches = [todo[i:i + BATCH] for i in range(0, len(todo), BATCH)]
        with cf.ThreadPoolExecutor(max_workers=4) as pool:
            futures = {pool.submit(ask_model, b, model, token): b for b in batches}
            for fut in cf.as_completed(futures):
                try:
                    got = {s["id"]: s for s in fut.result()}
                except Exception as e:  # noqa: BLE001 - keep the page alive with the fallback
                    error, got = str(e)[:300], {}
                for d in futures[fut]:
                    if d["id"] in got:
                        d["summary"] = {**clean_summary(got[d["id"]]), "by": model}
                        if d["status"] != "blocked" and finished(d):  # done work never "needs you"
                            d["summary"]["needs_you"] = ""
                        d["summarized_at"] = now_iso()
    for d in people:
        if "summary" not in d:
            d["summary"] = fallback(d)
            d["summarized_at"] = now_iso()
        if not d["summary"].get("task") and d.get("you_at"):  # keep the last title until the model writes a new one
            d["summary"]["task"] = ((cache.get(d["id"]) or {}).get("summary") or {}).get("task", "")
        if d["task_log"].get("title"):  # the agent named its task itself: that beats the model's guess
            d["summary"] = {**d["summary"], "task": d["task_log"]["title"], "task_by": "agent"}
        if "work" not in d["summary"]:  # keep the model's last word on the task, else guess from its words
            last = ((cache.get(d["id"]) or {}).get("summary") or {}).get("work")
            d["summary"]["work"] = last if last in ("coding", "other") and d["summary"].get("by") == "fallback" \
                else work_of(d["summary"], d)
        s = d["summary"]
        if d["status"] != "blocked" and stale_question(s, d.get("summarized_at"), d.get("_prompt_at", "")):
            d["summary"] = s = {**s, "needs_you": ""}
        if d["context_pct"] >= 85 and s.get("advice") == "keep":  # a model can be too gentle
            s["advice"], s["advice_why"] = "compact", f"context at {d['context_pct']}%"
        if d["context_pct"] < 40 and s.get("advice") == "compact":  # already compacted since that summary
            s["advice"], s["advice_why"] = "keep", f"context at {d['context_pct']}% after compacting" \
                if d.get("compacted_at") else f"context at {d['context_pct']}%"
        if d["status"] in ("working", "blocked") and s.get("advice") == "clear":
            s["advice"] = "keep"
    CACHE.write_text(json.dumps({d["id"]: stale.get(d["id"]) or {
        "fp": d["fp"], "summary": d["summary"], "at": d["summarized_at"], "by": d["summary"].get("by"),
        "status": d["status"], "you_at": d.get("you_at")} for d in people}))
    for d in people:
        log = d.pop("_log", {})
        d["tools"] = log.get("tools", [])[-5:]
        d["screen"] = "\n".join(d["screen"].splitlines()[-30:])
        for k in ("folder", "model_hint", "log_uuid", "fp", "_prompt_at"):
            d.pop(k, None)
    order = {"blocked": 0, "working": 1, "done": 2, "idle": 3}
    people.sort(key=lambda d: (order.get(d["status"], 4), -d["context_pct"], d["name"]))
    counts = {k: sum(1 for d in people if d["status"] == k and not d.get("asleep"))
              for k in ("working", "blocked", "done", "idle")}
    counts["asleep"] = sum(1 for d in people if d.get("asleep"))
    counts["claude_md"] = sum(1 for d in people if (d.get("claude_md") or {}).get("over"))
    full_at = now_iso()
    if quick:  # a live pass: the last full summary pass stays the one already on the page
        try:
            full_at = json.loads((OUT / "fleet.json").read_text()).get("full_at") or full_at
        except (OSError, ValueError):
            pass
    data = {"generated": now_iso(), "kind": "quick" if quick else "full", "full_at": full_at, "seconds": round(time.time() - start, 1), "model": model if use_llm else None,
            "summarized": len(todo) if use_llm else 0, "error": error, "refresh_every": 60,
            "counts": counts, "agents": people,
            "sessions": [{"name": hs["name"], "running": hs["running"], "default": hs["default"],
                          "agents": sum(1 for d in people if d["hv_session"] == hs["name"])} for hs in sessions],
            "advice": {k: sum(1 for d in people if d["summary"].get("advice") == k and not d.get("asleep"))
                       for k in ("compact", "clear")}}
    write(data)
    print(f"fleet: {len(people)} desks, {len(todo) if use_llm else 0} summarized"
          f"{' (' + error + ')' if error else ''} in {data['seconds']}s → {OUT / 'index.html'}")
    return 0


def live_superapp_ids() -> set | None:
    """The ids of the hivey app's chats in desks.json right now (None: unreadable, keep what was collected)."""
    try:
        rows = json.loads(SUPERAPP_DESKS.read_text())["desks"]
        return {str(r.get("id")) for r in rows if isinstance(r, dict)}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def drop_deleted_chats(data: dict) -> dict:
    """A long pass collects the desks first and writes a minute later: a hivey app chat deleted meanwhile
    (it left desks.json) must not come back on the page."""
    live = live_superapp_ids()
    if live is not None:
        data["agents"] = [d for d in data.get("agents", []) if d.get("superapp") is None or d.get("id") in live]
    return data


def write(data: dict) -> None:
    data = drop_deleted_chats(data)
    OUT.mkdir(parents=True, exist_ok=True)
    assets = SCRIPTS / "fleet"  # the page and its modules (Three.js, post-processing, the ship)
    rev = hashlib.sha1()  # the page's own files: an open page that loaded older ones reloads itself (fleet.js poll)
    for src in sorted(assets.rglob("*")):
        if not src.is_file() or src.name.startswith("."):
            continue
        rel = src.relative_to(assets)
        blob = src.read_bytes()
        if rel.suffix == ".b64":  # binary models travel base64 (skills install text files)
            rel, blob = rel.with_suffix(""), base64.b64decode(blob)
        if rel.suffix in (".js", ".html", ".css"):
            rev.update(rel.as_posix().encode() + blob)
        dst = OUT / ("index.html" if rel.as_posix() == "fleet.html" else rel)
        if not dst.is_file() or dst.read_bytes() != blob:
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(blob)
    data = {**data, "page_rev": rev.hexdigest()[:12]}
    tmp = OUT / "fleet.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False))
    os.replace(tmp, OUT / "fleet.json")


# A fleet tab already open in Chrome is reloaded and brought to the front; otherwise Chrome
# opens it in a new window of its own (not a tab in one of the user's windows). Without Chrome (or without permission to script it) the default browser opens it.
CHROME_FOCUS_SCRIPT = """
on run argv
  set theURL to item 1 of argv
  tell application "Google Chrome"
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        set u to URL of t
        if (u starts with "http://127.0.0.1:" or u starts with "http://localhost:") and (u contains "/fleet" or u contains "/office") then
          try
            set minimized of w to false
          end try
          set active tab index of w to i
          set index of w to 1
          tell t to reload
          activate
          return "refreshed the open tab"
        end if
      end repeat
    end repeat
    set w to make new window
    set URL of active tab of w to theURL
    activate
    return "opened a new Chrome window"
  end tell
end run
"""


def chrome_running() -> bool:
    p = subprocess.run(["pgrep", "-x", "Google Chrome"], capture_output=True)
    return p.returncode == 0


def show_in_browser(url: str) -> str:
    """Puts the fleet page in front of the user: the open Chrome tab refreshed, or a new window."""
    if sys.platform == "darwin":
        if chrome_running():
            try:
                p = subprocess.run(["osascript", "-e", CHROME_FOCUS_SCRIPT, url],
                                   capture_output=True, text=True, timeout=20)
                if p.returncode == 0:
                    return p.stdout.strip() or "opened in Chrome"
            except subprocess.TimeoutExpired:
                pass
        elif subprocess.run(["open", "-na", "Google Chrome", "--args", "--new-window", url],
                            capture_output=True).returncode == 0:
            return "opened a new Chrome window"
    subprocess.run(["open", url], capture_output=True)
    return "opened in the default browser"


def open_page(model: str) -> int:
    import serve
    data = OUT / "fleet.json"
    fresh = data.is_file() and time.time() - data.stat().st_mtime < STALE_SECONDS
    if not fresh:
        run(model, use_llm=False)  # seconds: desks and terminal lines now, summaries follow
    port = serve.ensure()
    if not port:
        print("fleet: the local page server did not start (see ~/.hivey/agent-map/server.log)", file=sys.stderr)
        return 1
    if not fresh:
        serve.request_fleet_refresh(port)
    url = f"http://127.0.0.1:{port}/fleet/"
    app = HOME / "Applications" / "hivey.app"
    # The hivey desktop app shows the fleet (Agents, Tasks, Board…): it opens there, not in Chrome, so the
    # pet's click and `hivey agent-map fleet` don't bring up the old browser page. HIVEY_FLEET_BROWSER=1: Chrome.
    if sys.platform == "darwin" and app.is_dir() and not os.environ.get("HIVEY_FLEET_BROWSER") \
            and subprocess.run(["open", "-a", str(app)], capture_output=True).returncode == 0:
        print(f"agent fleet: opened in the hivey app ({url} also works in a browser)")
        return 0
    how = show_in_browser(url)
    print(f"agent fleet: {url} ({how})")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="fleet.py", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    r = sub.add_parser("run")
    r.add_argument("--no-llm", action="store_true")
    r.add_argument("--quick", action="store_true", help="live pass: summarize only desks whose status changed")
    r.add_argument("--model", default="haiku")
    o = sub.add_parser("open")
    o.add_argument("--model", default="haiku")
    a = ap.parse_args(argv)
    if a.cmd == "run":
        return run(a.model, not a.no_llm, a.quick)
    if a.cmd == "open":
        return open_page(a.model)
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
