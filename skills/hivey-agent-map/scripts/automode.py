#!/usr/bin/env python3
"""Auto Mode: an agent keeps working toward a goal for a set time (1, 2, 4 or 10 hours) with a supervisor.

Turning it on (fleet page: 🤖 Auto on the agent, or `hivey agent-map auto start <desk> --hours 2`) opens an
"autopilot" tab in the agent's space running Claude (Fable, your subscription) in its own folder
~/.hivey/auto/<slug>/, with a brief (CLAUDE.md, from autopilot_brief.md) that makes it the agent's
supervisor until the time is up: it sets the goal and a task list, gets the agent a fresh start on Fable,
hands work to the agent or to workers (a Claude in the cloud, preferred, or a local worker pane in its own
folder, like a mini swarm) on the model the task needs, answers their questions within the guardrails,
reviews every finished turn and gives the next piece of work. When the goal is reached or the time is up it
writes what was achieved and what is missing to the agent's wiki and to its own MEMORY.md (read next time).

A watcher process (`auto watch <id>`, started by `start`) follows the agent's and the workers' panes and
types an event into the supervisor when one finishes a turn or asks something, checks in when nothing
happened for a while, says when the time is up and closes the tab after the wrap-up.

State: ~/.hivey/agent-map/auto/<id>.json. Standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
STATE_DIR = HOME / ".hivey/agent-map/auto"
AUTO_HOME = HOME / ".hivey/auto"  # the supervisors' own folders: ~/.hivey/auto/<slug>/
FLEET_JSON = HOME / ".hivey/agent-map/reports/fleet/fleet.json"
BRIEF = Path(__file__).with_name("autopilot_brief.md")
FABLE = "claude-fable-5-2"  # the latest Fable; interactive Claude runs on the user's subscription
HOURS = (1, 2, 4, 10)
POLL = 10           # seconds between the watcher's looks
CHECK_IN = 25 * 60  # a check-in for the supervisor after this long without an event
WRAP_WAIT = 30 * 60  # how long the wrap-up may take before the tab is closed anyway
ACTIVE = ("running", "wrapping", "pausing", "paused")
QUOTA_FILE = HOME / ".cache/ai-quota/claude.json"  # written by the Claude Code statusline (ai-quota skill)
PAUSE_AT = 95        # % of the 5-hour or weekly plan limit: pause the run and write a report first
PAUSE_WAIT = 20 * 60  # how long the supervisor gets to pause everyone and write the report
QUOTA_EVERY = 60     # seconds between looks at the usage file
HIVEY_EVERY = 60 * 60  # how often the hivey agent is asked to check a run's progress
NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")


# ---------------------------------------------------------------- helpers

def hivey_bin() -> str:
    return os.environ.get("HIVEY_BIN") or shutil.which("hivey") or str(HOME / ".local/bin/hivey")


def hv(*args: str, sock: str | None = None, timeout: int = 15) -> subprocess.CompletedProcess:
    env = None
    if sock:
        env = {k: v for k, v in os.environ.items() if not k.startswith("HERDR_")}
        env["HERDR_SOCKET_PATH"] = sock
    return subprocess.run([hivey_bin(), *args], capture_output=True, text=True, timeout=timeout, env=env)


def hv_json(*args: str, sock: str | None = None) -> dict:
    try:
        return json.loads(hv(*args, sock=sock).stdout or "{}").get("result") or {}
    except (ValueError, OSError, subprocess.SubprocessError):
        return {}


def now() -> float:
    return time.time()


def iso(t: float) -> str:
    return dt.datetime.fromtimestamp(t).astimezone().isoformat(timespec="minutes")


def slugify(text: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", text.lower())).strip("-")[:40] or "agent"


def state_path(sid: str) -> Path:
    return STATE_DIR / f"{sid}.json"


def load(sid: str) -> dict | None:
    try:
        return json.loads(state_path(sid).read_text())
    except (OSError, ValueError):
        return None


def save(st: dict) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = state_path(st["id"]).with_suffix(".tmp")
    tmp.write_text(json.dumps(st, indent=2))
    os.replace(tmp, state_path(st["id"]))


def all_states() -> list[dict]:
    out = []
    for f in sorted(STATE_DIR.glob("*.json")):
        try:
            out.append(json.loads(f.read_text()))
        except (OSError, ValueError):
            continue
    return out


def active_for(desk_id: str) -> dict | None:
    return next((s for s in all_states() if s.get("desk_id") == desk_id and s.get("status") in ACTIVE), None)


def summary(desk_id: str) -> dict | None:
    """What the fleet page shows on an agent's card (None when Auto Mode is off)."""
    st = active_for(desk_id)
    if not st:
        return None
    return {"id": st["id"], "status": st["status"], "ends": iso(st["ends"]), "left": max(0, int(st["ends"] - now())),
            "hours": st["hours"], "goal": st.get("goal", ""), "sheet": st.get("sheet", ""),
            "workers": [{"name": w["name"], "kind": w["kind"], "model": w.get("model", ""), "url": w.get("url", ""),
                         "pr": w.get("pr", "")} for w in st.get("workers", [])]}


def auto_panes() -> set[str]:
    """Panes Auto Mode runs (supervisors, local workers): the fleet page folds them into their agent."""
    out = set()
    for st in all_states():
        if st.get("status") in ACTIVE:
            out.add(st.get("sup_pane", ""))
            out.update(w.get("pane", "") for w in st.get("workers", []) if w.get("kind") == "local")
    return {p for p in out if p}


def desk(desk_id: str) -> dict | None:
    try:
        agents = json.loads(FLEET_JSON.read_text()).get("agents", [])
    except (OSError, ValueError):
        return None
    return next((a for a in agents if a.get("id") == desk_id), None)


def trust(folder: Path) -> None:
    """Mark a folder trusted in ~/.claude.json, as starting Claude Code there and saying yes does, so the
    supervisor and workers never stop at the "do you trust this folder?" question."""
    f = HOME / ".claude.json"
    try:
        data = json.loads(f.read_text())
    except (OSError, ValueError):
        return
    projects = data.setdefault("projects", {})
    # --add-dir resolves symlinks (an agent's wiki often links to ~/.agentknowledgehub/<slug>), and Claude Code
    # asks about the real path, so trust both spellings.
    keys = {str(folder), os.path.realpath(str(folder))}
    if all(projects.get(k, {}).get("hasTrustDialogAccepted") for k in keys):
        return
    for k in keys:
        projects.setdefault(k, {})["hasTrustDialogAccepted"] = True
    tmp = f.with_name(".claude.json.hivey-auto.tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.replace(tmp, f)


def log_path(st: dict) -> Path:
    return Path(st["sup_folder"]) / "runs" / f"{st['id']}.log"


def act(sid_or_st, who: str, action: str, detail: str = "") -> None:
    """One line in the run's action log (`auto log <id>`): every command and every watcher event, with its time,
    so the supervisor (and the user) can see what happened and when."""
    st = sid_or_st if isinstance(sid_or_st, dict) else load(sid_or_st)
    if not st or not st.get("sup_folder"):
        return
    f = log_path(st)
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        line = " ".join(str(detail).split())[:400]
        with f.open("a") as fh:
            fh.write(f"{dt.datetime.now():%Y-%m-%d %H:%M:%S}  {who:<10} {action:<14} {line}\n")
    except OSError:
        pass


def hide_wiki(folder: str, wiki: str) -> str:
    """An agent's wiki is often a symlink to ~/.agentknowledgehub/<slug>; git then shows the tracked wiki files as
    deleted and a careless `git add -A` would commit that. Hide it from git on this machine only (no commit):
    the link goes in .git/info/exclude and the tracked files under it are marked skip-worktree."""
    if not wiki or not os.path.islink(wiki):
        return ""
    top = git(folder, "rev-parse", "--show-toplevel")
    if top.returncode != 0:
        return ""
    top = top.stdout.strip()
    try:
        rel = os.path.relpath(wiki, top)
    except ValueError:
        return ""
    if rel.startswith(".."):
        return ""
    exclude = Path(top) / ".git/info/exclude"
    try:
        have = exclude.read_text() if exclude.is_file() else ""
        if f"/{rel}\n" not in have:
            exclude.parent.mkdir(parents=True, exist_ok=True)
            exclude.write_text(have + ("" if have.endswith("\n") or not have else "\n") + f"/{rel}\n")
    except OSError:
        return ""
    tracked = [t for t in git(top, "ls-files", "-z", "--", f"{rel}/").stdout.split("\0") if t]
    for i in range(0, len(tracked), 200):
        git(top, "update-index", "--skip-worktree", "--", *tracked[i:i + 200])
    return f"{rel} hidden from git ({len(tracked)} tracked files skip-worktree)"


def quota() -> dict | None:
    """The plan usage Claude Code last reported (any session of this account): the fuller of the 5-hour and the
    weekly window, as {"used": %, "window": "5-hour"|"weekly", "resets_at": ts}. None when unknown or stale."""
    try:
        if now() - QUOTA_FILE.stat().st_mtime > 15 * 60:
            return None
        rl = json.loads(QUOTA_FILE.read_text()).get("rate_limits") or {}
    except (OSError, ValueError):
        return None
    best = None
    for key, label in (("five_hour", "5-hour"), ("seven_day", "weekly")):
        w = rl.get(key) or {}
        if w.get("resets_at") and w["resets_at"] <= now():  # written before that window reset: no longer true
            continue
        if isinstance(w.get("used_percentage"), (int, float)):
            if not best or w["used_percentage"] > best["used"]:
                best = {"used": w["used_percentage"], "window": label, "resets_at": w.get("resets_at") or 0}
    return best


def hibernate_setting(space: str) -> str:
    """The space's own `hibernate after` setting, as `hivey agent-settings --hibernate` takes it."""
    out = subprocess.run([hivey_bin(), "agent-settings", space], capture_output=True, text=True, timeout=15).stdout
    m = re.search(r"hibernate after:\s*(.+)", out)
    if not m or "(default)" in m[1]:
        return "default"
    v = m[1].strip()
    if v.startswith("off"):
        return "off"
    n = re.match(r"(\d+)\s*(hour|day)", v)
    return f"{n[1]}{'h' if n[2] == 'hour' else 'd'}" if n else "default"


def keep_awake(st: dict) -> None:
    """hivey stops agents idle for a while (hibernate, 2 h by default). During Auto Mode the agent waits on its
    supervisor and a paused run waits hours for the limit to reset, so switch it off for the agent's space and
    remember the old setting for done() to put back."""
    try:
        old = hibernate_setting(st["slug"])
        subprocess.run([hivey_bin(), "agent-settings", st["slug"], "--hibernate", "off"],
                       capture_output=True, timeout=15)
        update(st["id"], hibernate_was=old)
        act(st, "hivey", "hibernate", f"off for this run (was {old})")
    except (OSError, subprocess.SubprocessError):
        pass


def wake(st: dict) -> None:
    """Resume any of the run's panes hivey hibernated anyway (the agent, local workers, the supervisor)."""
    out = subprocess.run([hivey_bin(), "hibernate"], capture_output=True, text=True, timeout=15).stdout
    asleep = {line.split()[0] for line in out.splitlines() if re.match(r"\s+w\w*:p\w+\s", line)}
    panes = [st["pane"], st.get("sup_pane", "")] + [w["pane"] for w in st.get("workers", []) if w.get("kind") == "local"]
    for pane in panes:
        if pane and pane in asleep:
            hv("hibernate", "wake", pane, sock=st.get("sock"), timeout=30)
            act(st, "watcher", "wake", pane)
            time.sleep(10)


def tell_hivey(st: dict, text: str) -> None:
    """A message to the hivey agent (the machine's always-on agent), which checks Auto Mode runs for the user.
    Delivered when it is idle; from the agent's own swarm when it has one, so the inbox shows whose run it is."""
    body = f"[auto {st['name']}] {text}"
    for extra in (["--from", f"{st['slug']}/master"], []):
        try:
            p = subprocess.run([hivey_bin(), "msg", "send", "hivey/master", *extra, body],
                               capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            return
        if p.returncode == 0:
            act(st, "hivey", "tell-hivey", text)
            return


def check_request(st: dict, why: str) -> str:
    left = max(0, int((st["ends"] - now()) / 60))
    return (f"{why} Run {st['id']}, status {st['status']}, {left} min left (ends "
            f"{dt.datetime.fromtimestamp(st['ends']):%H:%M}). Check its progress: `hivey agent-map auto log {st['id']} "
            f"--lines 40`, `hivey agent-map auto status --json`, read the agent ({st['pane']}) and supervisor "
            f"({st.get('sup_pane', '')}) panes. Fix stalls: a message sitting unsent in an input box (press Enter), a "
            "trust or permission prompt (the safe yes, never 'No, exit'), an agent idle while its supervisor waits "
            "(tell the supervisor with `hivey pane send-text <sup> \"[from hivey] …\"` + Enter), the watcher process "
            f"gone (`ps -eo pid,command | grep 'automode.py watch {st['id']}'`). Don't give the agents work or answer "
            "gates for the user. Tell the user only what needs them.")


def pane_status(pane: str, sock: str | None) -> str:
    got = hv_json("pane", "get", pane, sock=sock).get("pane") or {}
    return got.get("agent_status") or ("gone" if not got else "unknown")


def type_into(pane: str, text: str, sock: str | None) -> bool:
    """Type a message into a pane's prompt and press Enter."""
    if hv("pane", "send-text", pane, text, sock=sock).returncode != 0:
        return False
    time.sleep(0.4)
    return hv("pane", "send-keys", pane, "Enter", sock=sock).returncode == 0


def _squash(t: str) -> str:
    return re.sub(r"[^a-z0-9]", "", t.lower())


def transcript_has(folder: str, head: str, since: float) -> bool:
    """Did Claude Code, started in `folder`, record a user message starting like `head` since `since`? Its transcript
    (~/.claude/projects/<folder with every non-alphanumeric char as ->/*.jsonl) is the proof a message arrived: the
    screen shows only the last few dozen lines, so a sent message is often no longer on it."""
    d = HOME / ".claude/projects" / re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(folder))
    if not head or not d.is_dir():
        return False
    for f in d.glob("*.jsonl"):
        try:
            if f.stat().st_mtime < since - 2:
                continue
            with f.open("rb") as fh:
                fh.seek(max(0, f.stat().st_size - 400_000))
                tail = fh.read().decode("utf-8", "replace").splitlines()[1:]
        except OSError:
            continue
        for line in tail:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("type") != "user":
                continue
            c = (e.get("message") or {}).get("content")
            c = c if isinstance(c, str) else " ".join(x.get("text", "") for x in c or [] if isinstance(x, dict))
            if head in _squash(c):
                return True
    return False


def input_box(screen: str) -> str:
    """The text in Claude Code's input box: after the last prompt mark, up to the box's bottom rule."""
    if "\u276f" not in screen:
        return ""
    return screen.split("\u276f")[-1].split("\u2500" * 10)[0]


def deliver(pane: str, text: str, sock: str | None, folder: str = "") -> str:
    """Type a message and make sure it arrived. A message typed while Claude Code is busy with /clear or /model is
    lost, and one whose Enter was swallowed sits unsent in the input box. Proof of arrival is the session's
    transcript. Returns "sent", "queued", "unconfirmed" (busy, no proof yet) or "lost". Retypes at most once, and
    only when the agent is idle with an empty input box, so a message is never sent twice."""
    head = _squash(text)[:40]
    retyped = entered = False
    t0 = now()
    if not type_into(pane, text, sock):
        return "lost"
    while True:
        for _ in range(5):
            time.sleep(2)
            if folder and transcript_has(folder, head, t0):
                return "sent"
            screen = hv("pane", "read", pane, "--source", "recent", "--lines", "40", sock=sock).stdout
            if "queued" in screen.lower():
                return "queued"
            if not entered and head and head[:20] in _squash(input_box(screen)):
                entered = True  # typed but not sent: press Enter once more
                hv("pane", "send-keys", pane, "Enter", sock=sock)
        status = pane_status(pane, sock)
        if not folder:
            return "sent" if status == "working" else "unconfirmed"
        if status in ("working", "blocked"):
            return "unconfirmed"
        screen = hv("pane", "read", pane, "--source", "recent", "--lines", "40", sock=sock).stdout
        if retyped or _squash(input_box(screen)):
            return "lost"
        retyped = True  # idle, empty box, nothing in the transcript: it was lost; type it once more
        t0 = now()
        if not type_into(pane, text, sock):
            return "lost"


def notify(title: str, body: str) -> None:
    hv("notification", "show", "--title", title, "--body", body[:240])


# ---------------------------------------------------------------- start / stop

def parse_until(until: str) -> float | None:
    """"07:00" (the next 07:00 from now) or an ISO time, as a timestamp."""
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", until.strip())
    if m:
        t = dt.datetime.now().replace(hour=int(m[1]), minute=int(m[2]), second=0, microsecond=0)
        if t.timestamp() <= now():
            t += dt.timedelta(days=1)
        return t.timestamp()
    try:
        return dt.datetime.fromisoformat(until.strip()).timestamp()
    except ValueError:
        return None


def start(desk_id: str, hours: float = 0, goal: str = "", until: str = "") -> tuple[bool, str]:
    d = desk(desk_id)
    if not d:
        return False, "unknown agent (refresh the fleet page)"
    if d.get("outside") or d.get("asleep"):
        return False, "Auto Mode needs an agent running in hivey (start its session first)"
    if d.get("cli_id") != "claude":
        return False, "Auto Mode works with Claude Code agents"
    ends = parse_until(until) if until else None
    if until and not ends:
        return False, "--until: a time like 07:00 or an ISO date-time"
    if ends:
        hours = round((ends - now()) / 3600, 2)
        if not 0.25 <= hours <= 24:
            return False, "--until: between 15 minutes and 24 hours from now"
    elif hours not in HOURS:
        return False, f"hours: one of {', '.join(map(str, HOURS))} (or --until HH:MM)"
    if active_for(desk_id):
        return False, "it is already in Auto Mode"
    sock, pane = d.get("sock"), d["pane"]
    if d.get("hibernated"):
        hv("hibernate", "wake", pane, sock=sock, timeout=30)
    name = d["name"].split(" · ")[0].replace(" (outside hivey)", "")
    slug = slugify(name)
    sid = f"{slug}-{dt.datetime.now().strftime('%Y%m%d-%H%M')}"
    sup = AUTO_HOME / slug
    for sub in ("reports", "workers"):
        (sup / sub).mkdir(parents=True, exist_ok=True)
    folder = os.path.expanduser(d.get("folder") or d.get("cwd") or "")  # fleet.json keeps the short cwd
    if not folder or not os.path.isdir(folder) or Path(folder) == HOME:
        return False, "could not tell which folder the agent works in"
    wiki = (d.get("wiki") or {}).get("dir") or ""
    st = {"id": sid, "desk_id": desk_id, "name": name, "slug": slug, "pane": pane, "sock": sock,
          "workspace": d.get("workspace"), "folder": folder, "wiki": wiki, "sup_folder": str(sup),
          "hours": hours, "goal": goal.strip()[:2000], "started": now(), "ends": ends or now() + hours * 3600,
          "status": "running", "workers": [], "sheet": "", "sup_pane": "", "sup_tab": ""}
    (sup / "CLAUDE.md").write_text(brief(st))
    for f in (sup, folder, wiki):  # every folder the supervisor opens, so it never stops at a trust question
        if f:
            trust(Path(f))
    made = hv_json("tab", "create", "--workspace", d["workspace"], "--cwd", str(sup), "--label", "🤖 autopilot",
                   "--no-focus", sock=sock)
    sup_pane = (made.get("root_pane") or {}).get("pane_id")
    if not sup_pane:
        return False, "could not open the autopilot tab"
    st["sup_pane"], st["sup_tab"] = sup_pane, (made.get("tab") or {}).get("tab_id", "")
    save(st)
    act(st, "user", "start", f"{hours:g} h until {iso(st['ends'])}; goal: {st['goal'] or '(supervisor proposes)'}")
    keep_awake(st)
    tell_hivey(st, check_request(st, f"Auto Mode started (goal: {st['goal'][:300] or 'the supervisor proposes one'})."
                                     " I'll ask you to check it every hour until it finishes."))
    hidden = hide_wiki(folder, wiki)
    if hidden:
        act(st, "hivey", "wiki-git", hidden)
    cmd = (f"claude --model {FABLE} --dangerously-skip-permissions --add-dir {shlex.quote(folder)}"
           + (f" --add-dir {shlex.quote(wiki)}" if wiki else "")
           + f" -- {shlex.quote('Auto Mode is on for ' + name + '. Start with step 1 of your CLAUDE.md.')}")  # after --: --add-dir takes several
    hv("pane", "run", sup_pane, cmd, sock=sock)
    log = STATE_DIR / f"{sid}.log"
    subprocess.Popen([sys.executable, "-I", __file__, "watch", sid], stdin=subprocess.DEVNULL,
                     stdout=log.open("a"), stderr=subprocess.STDOUT, start_new_session=True)
    return True, f"Auto Mode on for {hours:g} h (until {dt.datetime.fromtimestamp(st['ends']):%H:%M}): its supervisor is in the 🤖 autopilot tab of {name}'s space"


def update(sid: str, **fields) -> dict | None:
    """Change some fields on a fresh read, so writers (watcher, supervisor tools) don't undo each other."""
    st = load(sid)
    if st:
        st.update(fields)
        save(st)
    return st


def stop(sid: str, reason: str = "user") -> tuple[bool, str]:
    st = load(sid)
    if not st or st.get("status") not in ACTIVE:
        return False, "Auto Mode is not on"
    with (STATE_DIR / f"{sid}.inbox").open("a") as f:  # the watcher passes it on to the supervisor
        f.write(json.dumps({"stop": reason}) + "\n")
    return True, "Auto Mode is stopping: its supervisor writes what it achieved, then the tab closes"


EARLY_OK = 15 * 60  # the supervisor may close on its own only this close to the end


def paused(sid: str) -> tuple[bool, str]:
    """The supervisor: everyone is paused and the pause report is written."""
    st = load(sid)
    if not st or st.get("status") not in ("pausing", "paused"):
        return False, "this run is not pausing"
    update(sid, status="paused")
    when = dt.datetime.fromtimestamp(st.get("resume_at") or now())
    return True, f"paused; the watcher resumes the run after the limit resets ({when:%a %H:%M}). End your turn now."


def resume(sid: str) -> tuple[bool, str]:
    """Resume a paused run now (the user, or the watcher once the limit has reset)."""
    st = load(sid)
    if not st or st.get("status") not in ("pausing", "paused"):
        return False, "this run is not paused"
    update(sid, status="running", resume_at=0, resumed=now())
    with (STATE_DIR / f"{sid}.inbox").open("a") as f:
        f.write(json.dumps({"resume": True}) + "\n")
    return True, "resuming: the watcher wakes the panes and tells the supervisor"


def extend(sid: str, until: str = "", hours: float = 0) -> tuple[bool, str]:
    """Change a running run's end time; the watcher tells the supervisor."""
    st = load(sid)
    if not st or st.get("status") not in ACTIVE:
        return False, "Auto Mode is not running"
    ends = parse_until(until) if until else (now() + hours * 3600 if hours else None)
    if not ends or not now() + 300 <= ends <= now() + 24 * 3600:
        return False, "give --until HH:MM or --hours N (5 minutes to 24 hours from now)"
    st = update(sid, ends=ends, hours=round((ends - st["started"]) / 3600, 2)) or st
    try:  # the brief says the end time too: keep it right for the next fresh read
        (Path(st["sup_folder"]) / "CLAUDE.md").write_text(brief(st))
    except (OSError, KeyError):
        pass
    with (STATE_DIR / f"{sid}.inbox").open("a") as f:
        f.write(json.dumps({"ends": ends}) + "\n")
    return True, f"{st['name']}'s Auto Mode now ends at {dt.datetime.fromtimestamp(ends):%H:%M}"


def done(sid: str, goal_reached: bool = False, note: str = "", blocked: str = "", force: bool = True) -> tuple[bool, str]:
    st = load(sid)
    if not st:
        return False, "unknown Auto Mode run"
    left = st.get("ends", 0) - now()
    if not force and st.get("status") == "running" and left > EARLY_OK and not blocked:
        return False, (f"{int(left / 60)} min left: Auto Mode keeps working until TIME UP. Goal reached? Set the next "
                       f"goal from the agent's mission and what is still missing (auto set {sid} --goal \"…\"), "
                       "add its tasks and keep the agent and workers busy. Plan usage is no reason to stop. Close early "
                       f"only when every task left needs the user: auto done {sid} --blocked \"<why>\"")
    if blocked:
        note = (note + " · " if note else "") + "closed early: " + blocked
    if st.get("hibernate_was"):
        subprocess.run([hivey_bin(), "agent-settings", st["slug"], "--hibernate", st["hibernate_was"]],
                       capture_output=True, timeout=15)
    st = update(sid, status="finished", finished=now(), goal_reached=goal_reached, note=note[:500]) or st
    tell_hivey(st, f"Auto Mode finished{' (goal reached)' if goal_reached else ''}: {note[:300] or 'see its report'}. "
                   f"Reports: {st.get('sup_folder', '')}/reports/. Tell the user the outcome and what needs them.")
    notify(f"🤖 {st['name']}: Auto Mode finished", ("Goal reached. " if goal_reached else "") + (note or "See its report."))
    return True, "finished"


# ---------------------------------------------------------------- the supervisor's tools

def fresh(sid: str) -> tuple[bool, str]:
    """The agent's fresh start: /clear its conversation and switch it to Fable (it must be idle)."""
    st = load(sid)
    if not st:
        return False, "unknown Auto Mode run"
    status = pane_status(st["pane"], st["sock"])
    if status in ("working", "blocked"):
        return False, f"the agent is {status}; wait until it is idle"
    type_into(st["pane"], "/clear", st["sock"])
    time.sleep(3)
    type_into(st["pane"], f"/model {FABLE}", st["sock"])
    for _ in range(15):  # wait until /model is done, so the next `auto say` isn't lost
        time.sleep(2)
        if pane_status(st["pane"], st["sock"]) in ("idle", "done"):
            break
    time.sleep(3)
    update(sid, fresh_at=now())
    return True, "cleared and switched to Fable; it is ready for `auto say`"


def target(st: dict, who: str) -> str | None:
    if who in ("", "agent"):
        return st["pane"]
    w = next((w for w in st.get("workers", []) if w["name"] == who and w["kind"] == "local"), None)
    return w["pane"] if w else None


def say(sid: str, text: str, who: str = "agent") -> tuple[bool, str]:
    st = load(sid)
    pane = target(st, who) if st else None
    if not pane:
        return False, "unknown agent or worker"
    wait = st.get("fresh_at", 0) + 10 - now()
    if who in ("", "agent") and wait > 0:
        time.sleep(wait)
    folder = st["folder"] if who in ("", "agent") else str(Path(st["sup_folder"]) / "workers" / who)
    got = deliver(pane, text, st["sock"], folder)
    if got == "lost":
        return False, "the message did not arrive (not in its transcript, typed twice): `auto read` it, then say it again"
    return True, got


def key(sid: str, keyname: str, who: str = "agent") -> tuple[bool, str]:
    st = load(sid)
    pane = target(st, who) if st else None
    if not pane or keyname not in ("Enter", "Escape", "Up", "Down", "Tab", "1", "2", "3"):
        return False, "unknown agent/worker or key"
    ok = hv("pane", "send-keys", pane, keyname, sock=st["sock"]).returncode == 0
    return (True, "pressed") if ok else (False, "could not press it")


def read(sid: str, who: str = "agent", lines: int = 80) -> tuple[bool, str]:
    st = load(sid)
    pane = target(st, who) if st else None
    if not pane:
        return False, "unknown agent or worker"
    p = hv("pane", "read", pane, "--source", "recent", "--lines", str(lines), sock=st["sock"])
    return p.returncode == 0, p.stdout


def worker(sid: str, name: str, task: str, model: str, cloud: bool) -> tuple[bool, str]:
    st = load(sid)
    if not st or st.get("status") not in ACTIVE:
        return False, "Auto Mode is not on"
    if not NAME.match(name) or any(w["name"] == name for w in st.get("workers", [])):
        return False, "name: lowercase letters, digits and dashes, not used yet in this run"
    if cloud:
        marker = f"hivey-auto:{sid}/{name}"
        task += (f"\n\nPut the line `{marker}` in your pull request's body: your supervisor finds your work by it. "
                 "If `gh pr create` fails, push your claude/ branch anyway and say so.")
        p = subprocess.run([hivey_bin(), "cloud", "run", task, "--name", name, "--model", model],
                           cwd=st["folder"], capture_output=True, text=True, timeout=600)
        if p.returncode != 0:
            return False, (p.stderr or p.stdout).strip()[-600:] or "hivey cloud run failed"
        out = p.stdout + p.stderr
        session = (re.search(r"\b((?:session|cse)_[A-Za-z0-9]{8,})", out) or [None, ""])[1]
        branch = (re.search(r"\b(hivey-cloud/[\w.-]+)", out) or [None, ""])[1]
        st = load(sid) or st
        st["workers"].append({"name": name, "kind": "cloud", "model": model, "task": task[:300], "started": now(),
                              "session": session, "url": f"https://claude.ai/code/{session}" if session else "",
                              "branch": branch, "marker": marker, "pr": ""})
        save(st)
        return True, (f"cloud worker {name} started" + (f": https://claude.ai/code/{session}" if session else "")
                      + ". The watcher tells you when its pull request opens.")
    folder = Path(st["sup_folder"]) / "workers" / name
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "TASK.md").write_text(
        f"# {name}\n\nYou are a worker in {st['name']}'s Auto Mode. Your supervisor gave you this task:\n\n{task}\n\n"
        f"Work in this folder; the agent's folder is {st['folder']} (you may read and change it as the task says).\n"
        "Check your work with a real check (run it, test it). Commit only on a branch, never push to main, never\n"
        "publish, post, deploy, delete outside this folder or message anyone: say so and stop instead.\n"
        "End your final answer with what you did, how you checked it, and `DONE: <3 words>` on its own line.\n")
    trust(folder)
    trust(Path(st["folder"]))
    made = hv_json("pane", "split", st["sup_pane"], "--direction", "right", sock=st["sock"])
    pane = (made.get("pane") or made.get("new_pane") or {}).get("pane_id") or made.get("pane_id")
    if not pane:
        return False, "could not open a pane for the worker"
    cmd = (f"cd {shlex.quote(str(folder))} && claude --model {shlex.quote(model)} --dangerously-skip-permissions "
           f"--add-dir {shlex.quote(st['folder'])} -- {shlex.quote('Read TASK.md and do it.')}")
    hv("pane", "run", pane, cmd, sock=st["sock"])
    st["workers"].append({"name": name, "kind": "local", "pane": pane, "model": model, "task": task[:300], "started": now()})
    save(st)
    return True, f"worker {name} started in pane {pane} ({model})"


def set_fields(sid: str, sheet: str = "", goal: str = "") -> tuple[bool, str]:
    st = load(sid)
    if not st:
        return False, "unknown Auto Mode run"
    if sheet:
        st["sheet"] = sheet.strip()[:500]
    if goal:
        st["goal"] = goal.strip()[:2000]
    save(st)
    return True, "saved"


GITIGNORE = """.DS_Store
.env
.env.*
!.env.example
*.pem
*.key
*.p12
id_rsa*
credentials*.json
node_modules/
__pycache__/
.venv/
venv/
dist/
build/
.next/
*.log
"""
LEAKS_CONFIG = HOME / ".claude/skills/git-scan-secrets/gitleaks.toml"  # allowlists EnvSave es_ keys


def git(folder: str, *args: str, timeout: int = 120) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", folder, *args], capture_output=True, text=True, timeout=timeout)


def leaks(folder: str) -> str:
    """gitleaks over every commit that would be pushed; '' when clean, else what it found (redacted)."""
    gl = shutil.which("gitleaks") or "/opt/homebrew/bin/gitleaks"
    if not os.path.exists(gl):
        return "gitleaks is not installed (brew install gitleaks), so the secret check could not run"
    out = STATE_DIR / f"leaks-{os.getpid()}.json"
    cmd = [gl, "git", folder, "--no-banner", "--redact", "--exit-code", "1", "--log-level", "error",
           "--report-format", "json", "--report-path", str(out)]
    if LEAKS_CONFIG.exists():
        cmd += ["--config", str(LEAKS_CONFIG)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
        if r.returncode == 0:
            return ""
        try:
            files = sorted({f.get("File", "?") for f in json.loads(out.read_text() or "[]")})
        except (OSError, ValueError):
            files = []
        return ("possible secrets in: " + ", ".join(files[:10])) if files else \
            "the secret check failed: " + ((r.stderr or r.stdout).strip()[-300:] or f"gitleaks exit {r.returncode}")
    finally:
        out.unlink(missing_ok=True)


def remote(sid: str) -> tuple[bool, str]:
    """Make sure the agent's folder is a git repository with a GitHub remote: a new private repo when it has none."""
    st = load(sid)
    if not st:
        return False, "unknown Auto Mode run"
    folder = st["folder"]
    inside = git(folder, "rev-parse", "--show-toplevel")
    if inside.returncode == 0:
        top = inside.stdout.strip()
        if Path(top) == HOME:
            return False, "the folder sits inside a git repository at your home folder: needs the user"
        if git(top, "remote").stdout.strip():
            url = git(top, "remote", "get-url", "origin").stdout.strip() or git(top, "remote", "-v").stdout.split()[1]
            return True, f"already has a remote: {url}"
        fresh_repo = False
    else:  # not a repository yet: init, a safe .gitignore, one commit of what is there
        top, fresh_repo, made_gi = folder, True, False
        git(top, "init", "-q", "-b", "main")
        gi = Path(top) / ".gitignore"
        made_gi = not gi.exists()
        if made_gi:
            gi.write_text(GITIGNORE)
        git(top, "add", "-A")
        c = git(top, "commit", "-q", "-m", "chore: initial commit (hivey Auto Mode)")
        if c.returncode != 0:
            return False, "git commit failed: " + (c.stderr or c.stdout).strip()[-300:]
    found = leaks(top)
    if found:
        if fresh_repo:  # undo what this made, keep the user's files
            shutil.rmtree(Path(top) / ".git", ignore_errors=True)
            if made_gi:
                (Path(top) / ".gitignore").unlink(missing_ok=True)
        return False, f"not pushed: {found}. Needs the user: move them out (EnvSave) or add them to .gitignore"
    name = slugify(Path(top).name) or st["slug"]
    if subprocess.run(["gh", "repo", "view", name], capture_output=True, timeout=30).returncode == 0:
        name = f"{name}-{dt.datetime.now().strftime('%Y%m%d')}"
    r = subprocess.run(["gh", "repo", "create", name, "--private", "--source", top, "--remote", "origin"],
                       capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        return False, "gh repo create failed: " + (r.stderr or r.stdout).strip()[-300:]
    branch = git(top, "branch", "--show-current").stdout.strip() or "main"
    p = git(top, "push", "-u", "origin", branch, timeout=600)
    if p.returncode != 0:
        return False, "repo created but the push failed: " + (p.stderr or p.stdout).strip()[-300:]
    url = git(top, "remote", "get-url", "origin").stdout.strip()
    update(sid, repo=url)
    return True, (f"new private repo {url}, {branch} pushed. Cloud workers need the Claude GitHub App to reach it: "
                  "if the app is limited to selected repositories, add a 'Needs the user' row and use local workers")


# ---------------------------------------------------------------- the watcher

CLOUD_EVERY = 120  # seconds between looks at the cloud workers' pull requests


def cloud_news(sid: str) -> list[str]:
    """Pull requests the cloud workers opened (found by their marker line) and claude/ branches they pushed."""
    st = load(sid)
    if not st:
        return []
    out, changed = [], False
    for w in st.get("workers", []):
        if w.get("kind") != "cloud" or w.get("pr"):
            continue
        try:
            p = subprocess.run(["gh", "pr", "list", "--state", "all", "--search", f"\"{w['marker']}\" in:body",
                                "--json", "url,state,headRefName"], cwd=st["folder"], capture_output=True, text=True, timeout=30)
            prs = json.loads(p.stdout or "[]")
        except (OSError, ValueError, subprocess.SubprocessError, KeyError):
            continue
        if prs:
            w["pr"] = prs[0]["url"]
            changed = True
            out.append(f"[auto] cloud worker {w['name']} opened its pull request: {w['pr']} ({prs[0]['state'].lower()}). "
                       "Check it (gh pr view / gh pr diff, run its tests).")
            continue
        try:
            heads = subprocess.run(["git", "ls-remote", "--heads", "origin", "claude/*"], cwd=st["folder"],
                                   capture_output=True, text=True, timeout=30).stdout.split()
        except (OSError, subprocess.SubprocessError):
            heads = []
        new = [h.removeprefix("refs/heads/") for h in heads if h.startswith("refs/heads/claude/")
               and h.removeprefix("refs/heads/") not in w.get("seen_branches", [])]
        if new:
            w.setdefault("seen_branches", []).extend(new)
            changed = True
            out.append(f"[auto] a claude/ branch was pushed ({', '.join(new)}): maybe cloud worker {w['name']}'s work "
                       f"without a pull request. Look at it; its session: {w.get('url') or '(unknown)'}")
    if changed:
        fresh = load(sid) or st
        by_name = {w["name"]: w for w in st.get("workers", [])}
        fresh["workers"] = [by_name.get(w["name"], w) for w in fresh.get("workers", [])]
        save(fresh)
    return out


WRAP_UP = ("Do the wrap-up in your CLAUDE.md (report, wiki, MEMORY.md, task list), stop your local workers, "
           "then run: hivey agent-map auto done {sid}")


PAUSE = ("[auto] USAGE {used}% of the {window} plan limit: PAUSE NOW, before it runs out (it resets {at}). "
         "1) Tell the agent and each local worker to stop at a safe point, commit their work on its branch and update "
         "their Status, then wait (auto say). 2) Write reports/<date>-<HHMM>-pause.md: what is done (with evidence), "
         "what was in progress, and the exact next steps to continue. 3) Update MEMORY.md and the task list. "
         "4) Run: hivey agent-map auto paused {sid}  — then end your turn. The watcher resumes the run when the "
         "limit resets. Be brief: little usage is left.")
RESUMED = ("[auto] RESUMED: the usage limit has reset. Read your newest pause report in reports/ and MEMORY.md, "
           "`auto log {sid}` and `auto read` the agent, then hand out the next tasks and keep going until TIME UP.")


def watch(sid: str) -> int:
    seen: dict[str, str] = {}
    events: list[str] = []
    last_event = last_cloud = now()
    last_quota = 0.0
    last_hivey = now()
    inbox = STATE_DIR / f"{sid}.inbox"
    while True:
        st = load(sid)
        if not st or st.get("status") not in ACTIVE:
            break
        sock = st["sock"]
        if pane_status(st["sup_pane"], sock) == "gone":  # the autopilot tab was closed by hand
            act(st, "watcher", "done", "its autopilot tab was closed")
            done(sid, note="its autopilot tab was closed")
            break
        if inbox.is_file():  # stop requests (the fleet page's Stop, `auto stop`)
            for line in inbox.read_text().splitlines():
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                reason = msg.get("stop")
                if msg.get("ends"):
                    events.append(f"[auto] The user changed the end time: Auto Mode now ends at "
                                  f"{dt.datetime.fromtimestamp(msg['ends']):%H:%M} (TIME UP comes then). "
                                  "Plan the work to fit and keep everyone busy until then.")
                if msg.get("resume"):
                    wake(st)
                    tell_hivey(st, check_request(st, "Resumed by hand."))
                    last_hivey = now()
                    events.append(RESUMED.format(sid=sid))
                if reason and st["status"] in ("pausing", "paused"):  # no usage left for a wrap-up: close now
                    act(st, "watcher", "done", f"stopped ({reason}) while paused")
                    done(sid, note=f"stopped ({reason}) while paused for the usage limit; see the pause report")
                    break
                if reason and st["status"] == "running":
                    st = update(sid, status="wrapping", wrap_since=now()) or st
                    events.append(f"[auto] STOPPED ({reason}): Auto Mode ends now. " + WRAP_UP.format(sid=sid))
            inbox.unlink(missing_ok=True)
            if (load(sid) or {}).get("status") == "finished":
                break
        panes = [("the agent", "agent", st["pane"])] + [
            (f"worker {w['name']}", w["name"], w["pane"]) for w in st.get("workers", []) if w.get("kind") == "local"]
        for label, who, pane in panes:
            cur, prev = pane_status(pane, sock), seen.get(pane)
            seen[pane] = cur
            if prev is None or cur == prev:
                continue
            act(st, "watcher", "pane", f"{label}: {prev} -> {cur}")
            read_cmd = f"hivey agent-map auto read {sid}" + ("" if who == "agent" else f" --who {who}")
            if cur == "blocked":
                events.append(f"[auto] {label} is waiting for an answer. Read it: {read_cmd}")
            elif prev == "working" and cur in ("idle", "done"):
                events.append(f"[auto] {label} finished its turn. Read it: {read_cmd}")
            elif cur == "gone":
                events.append(f"[auto] {label}'s pane is gone.")
        if now() - last_cloud > CLOUD_EVERY:  # cloud workers: their pull request, or a pushed claude/ branch
            last_cloud = now()
            for msg in cloud_news(sid):
                events.append(msg)
        if now() - last_quota > QUOTA_EVERY:
            last_quota = now()
            q = quota()
            if st["status"] == "running" and q and q["used"] >= PAUSE_AT and now() < st["ends"] - EARLY_OK:
                st = update(sid, status="pausing", pause_since=now(), resume_at=q["resets_at"],
                            pause_window=q["window"]) or st
                act(st, "watcher", "pause", f"{q['window']} usage {q['used']}%; resets "
                    f"{dt.datetime.fromtimestamp(q['resets_at']):%a %H:%M}")
                tell_hivey(st, f"Paused at {q['used']}% of the {q['window']} limit; resumes after "
                               f"{dt.datetime.fromtimestamp(q['resets_at']):%a %H:%M}. Check in 25 min that the pause "
                               f"report is in {st['sup_folder']}/reports/ and the status is paused.")
                events.append(PAUSE.format(sid=sid, used=q["used"], window=q["window"],
                                           at=f"{dt.datetime.fromtimestamp(q['resets_at']):%a %H:%M}"))
            elif st["status"] == "paused" and now() >= st.get("resume_at", 0) + 60 and now() < st["ends"]:
                if not q or q["used"] < PAUSE_AT:  # the window really reset
                    st = update(sid, status="running", resume_at=0, resumed=now()) or st
                    act(st, "watcher", "resume", f"usage now {q['used'] if q else '?'}%")
                    tell_hivey(st, check_request(st, "Resumed after the usage limit reset."))
                    last_hivey = now()
                    wake(st)
                    events.append(RESUMED.format(sid=sid))
        if st["status"] == "pausing" and now() - st.get("pause_since", now()) > PAUSE_WAIT:
            st = update(sid, status="paused") or st
            act(st, "watcher", "paused", "the supervisor did not confirm in time; paused anyway")
        if st["status"] in ("pausing", "paused") and now() >= st["ends"]:
            act(st, "watcher", "done", "time is up while paused")
            done(sid, note=f"time ran out while paused for the {st.get('pause_window', '')} usage limit; "
                           "see the pause report in reports/")
            break
        if now() - last_hivey > HIVEY_EVERY and st["status"] in ("running", "wrapping"):
            last_hivey = now()
            tell_hivey(st, check_request(st, "Hourly progress check."))
        if st["status"] == "paused":  # nothing to tell a paused supervisor (it has no usage left)
            events.clear()
            time.sleep(POLL)
            continue
        if st["status"] == "running" and now() >= st["ends"]:
            st = update(sid, status="wrapping", wrap_since=now()) or st
            events.append("[auto] TIME UP: Auto Mode ends now. " + WRAP_UP.format(sid=sid))
        if pane_status(st["sup_pane"], sock) in ("idle", "done", "unknown"):
            if not events and st["status"] == "running" and now() - last_event > CHECK_IN:
                left = int((st["ends"] - now()) / 60)
                events.append(f"[auto] check-in: {left} min left. Look at the cloud workers (hivey cloud status), "
                              "update the task list and keep the work moving toward the goal. If the goal is reached, "
                              "set the next one and keep going until TIME UP.")
            if events and deliver(st["sup_pane"], "\n".join(events[:6]), sock, st["sup_folder"]) != "lost":
                for e in events[:6]:
                    act(st, "watcher", "event", e)
                del events[:6]
                last_event = now()
        if st["status"] == "wrapping" and now() - st.get("wrap_since", now()) > WRAP_WAIT:
            act(st, "watcher", "done", "the wrap-up took too long; the tab was closed")
            done(sid, note="the wrap-up took too long; the tab was closed")
            break
        time.sleep(POLL)
    st = load(sid) or {}
    if st.get("status") == "finished":  # leave a minute to read it, then close the tab and the local workers
        time.sleep(60)
        for w in st.get("workers", []):
            if w.get("kind") == "local" and w.get("pane"):
                hv("pane", "close", w["pane"], sock=st.get("sock"))
        if st.get("sup_tab"):
            hv("tab", "close", st["sup_tab"], sock=st.get("sock"))
    return 0


# ---------------------------------------------------------------- the brief

def brief(st: dict) -> str:
    text = BRIEF.read_text()
    memory = Path(st["sup_folder"]) / "MEMORY.md"
    fields = {
        "NAME": st["name"], "ID": st["id"], "FOLDER": st["folder"], "WIKI": st["wiki"] or "(none)",
        "SUP": st["sup_folder"], "HOURS": str(st["hours"]), "ENDS": iso(st["ends"]), "FABLE": FABLE,
        "GOAL": st["goal"] or "(none given: propose one in step 2)",
        "MEMORY": memory.read_text()[-6000:] if memory.is_file() else "(first Auto Mode run for this agent)",
        "DATE": dt.date.today().isoformat(),
    }
    for k, v in fields.items():
        text = text.replace("{{" + k + "}}", v)
    return text


# ---------------------------------------------------------------- command line

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="hivey agent-map auto", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("start", help="turn Auto Mode on for an agent (its fleet id, e.g. wG:p1)")
    s.add_argument("desk"); s.add_argument("--hours", type=float, default=0); s.add_argument("--goal", default="")
    s.add_argument("--until", default="", help="end at this time instead (07:00, or an ISO date-time)")
    s = sub.add_parser("extend", help="change a running run's end time (the supervisor is told)")
    s.add_argument("id"); s.add_argument("--until", default=""); s.add_argument("--hours", type=float, default=0)
    s = sub.add_parser("paused", help="the supervisor: everyone is paused and the pause report is written")
    s.add_argument("id")
    s = sub.add_parser("resume", help="resume a run paused for the usage limit now")
    s.add_argument("id")
    s = sub.add_parser("log", help="the run's action log: every command and event, with times")
    s.add_argument("id"); s.add_argument("--lines", type=int, default=60)
    s = sub.add_parser("stop", help="end Auto Mode now (its supervisor wraps up first)")
    s.add_argument("id"); s.add_argument("--reason", default="user")
    s = sub.add_parser("done", help="the supervisor: the wrap-up is written, close Auto Mode")
    s.add_argument("id"); s.add_argument("--goal", action="store_true", help="the goal was reached"); s.add_argument("--note", default="")
    s.add_argument("--blocked", default="", help="close before TIME UP: every task left needs the user (why)")
    sub.add_parser("status", help="Auto Mode runs (active first)").add_argument("--json", action="store_true")
    s = sub.add_parser("fresh", help="the supervisor: /clear the agent and switch it to Fable")
    s.add_argument("id")
    s = sub.add_parser("say", help="the supervisor: type a message into the agent (or a local worker) and press Enter")
    s.add_argument("id"); s.add_argument("text"); s.add_argument("--who", default="agent")
    s = sub.add_parser("key", help="the supervisor: press a key in the agent (Enter = first option, Escape = no)")
    s.add_argument("id"); s.add_argument("key"); s.add_argument("--who", default="agent")
    s = sub.add_parser("read", help="the supervisor: the bottom of the agent's (or a worker's) terminal")
    s.add_argument("id"); s.add_argument("--who", default="agent"); s.add_argument("--lines", type=int, default=80)
    s = sub.add_parser("worker", help="the supervisor: start a worker (local pane in its own folder, or --cloud)")
    s.add_argument("id"); s.add_argument("name"); s.add_argument("task")
    s.add_argument("--model", default="sonnet"); s.add_argument("--cloud", action="store_true")
    s = sub.add_parser("set", help="the supervisor: save the task list's link or the goal")
    s.add_argument("id"); s.add_argument("--sheet", default=""); s.add_argument("--goal", default="")
    s = sub.add_parser("remote", help="the supervisor: give the agent's folder a private GitHub repo if it has no remote")
    s.add_argument("id")
    s = sub.add_parser("watch", help=argparse.SUPPRESS)
    s.add_argument("id")
    a = ap.parse_args(argv)
    if a.cmd == "watch":
        return watch(a.id)
    if a.cmd == "log":
        st = load(a.id)
        if not st:
            print("unknown Auto Mode run")
            return 1
        f = log_path(st)
        lines = f.read_text().splitlines() if f.is_file() else []
        print("\n".join(lines[-a.lines:]) if lines else "(nothing logged yet)")
        return 0
    if a.cmd == "status":
        runs = sorted(all_states(), key=lambda s: (s.get("status") not in ACTIVE, -s.get("started", 0)))
        if a.json:
            print(json.dumps(runs, indent=2))
        for r in runs[:20] if not a.json else []:
            left = f"{max(0, int((r['ends'] - now()) / 60))} min left" if r.get("status") in ACTIVE else r.get("status")
            print(f"{r['id']:40} {r['name']:22} {r['hours']:>4g} h  {left}  {r.get('goal', '')[:60]}")
        return 0
    ok, msg = {
        "start": lambda: start(a.desk, a.hours, a.goal, a.until),
        "extend": lambda: extend(a.id, a.until, a.hours),
        "paused": lambda: paused(a.id),
        "resume": lambda: resume(a.id),
        "stop": lambda: stop(a.id, a.reason),
        "done": lambda: done(a.id, a.goal, a.note, a.blocked, force=False),
        "fresh": lambda: fresh(a.id),
        "say": lambda: say(a.id, a.text, a.who),
        "key": lambda: key(a.id, a.key, a.who),
        "read": lambda: read(a.id, a.who, a.lines),
        "worker": lambda: worker(a.id, a.name, a.task, a.model, a.cloud),
        "set": lambda: set_fields(a.id, a.sheet, a.goal),
        "remote": lambda: remote(a.id),
    }[a.cmd]()
    if a.cmd != "start":  # start logs itself once the run exists
        who = "user" if a.cmd in ("stop", "extend", "resume") else "supervisor"
        what = {"say": lambda: f"to {a.who}: {a.text}", "key": lambda: f"{a.key} to {a.who}",
                "read": lambda: a.who, "worker": lambda: f"{a.name} ({a.model}{', cloud' if a.cloud else ''}): {a.task}",
                "set": lambda: " ".join(x for x in (a.sheet and f"sheet {a.sheet}", a.goal and f"goal: {a.goal}") if x),
                "done": lambda: f"goal={a.goal} {a.note} {a.blocked and 'blocked: ' + a.blocked}",
                "stop": lambda: a.reason, "extend": lambda: a.until or f"{a.hours} h"}.get(a.cmd, lambda: "")()
        act(a.id, who, a.cmd, f"{what} => {'ok' if ok else 'FAILED'}: {msg if a.cmd != 'read' else ''}")
    print(msg)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
