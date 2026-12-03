---
name: hivey
description: Operate hivey, the terminal workspace for swarms of AI agents (a herdr fork). Use when the user says hivey (or "hyver"/"hybrid" meaning hivey) and wants to start, attach, detach, close or stop hivey sessions; create, launch, inspect, pause, relaunch or message swarms; schedule master check-ins; list, install, link, enable or configure plugins/addons (Slack relay, dashboard, GitHub, watcher); or write a new hivey plugin (an addon pane or a swarm setup provider). Also for hivey troubleshooting (keys, click-to-master, missing features after an upgrade).
---

> Local additions: if `EXTRA_SKILL.md` exists in this skill's folder, read it too and follow it.
> It holds this machine's own additions; hivey updates never touch it, so put local changes
> there, never here.

# hivey

hivey runs swarms of coding agents (Claude Code, Codex, Grok, Antigravity/Gemini `agy`): **one space per swarm, pane 1 = the master
(coordinator)**, a message bus between agents (`hivey msg`), addons (plugins) in the swarm's space,
and a "swarms" sidebar. It's a fork of herdr; every `herdr` command works as `hivey`.

- Binary: `hivey` (`~/.local/bin/hivey`). Repo: the clone hivey was installed from (`hivey update` uses it; `HIVEY_REPO` overrides)
  (guide `docs/hivey-guide.md`, plugins `plugins/`, provider guide `docs/hivey-providers.md`).
- Config: `~/.config/hivey/config.toml`. Plugin configs: `hivey plugin config-dir <id>`.
- The original `herdr` (separate binary and server) may also be running: never touch it.

## Rules

- **Stopping a session stops its agents.** Detaching doesn't. Ask before `session stop`,
  `server stop`, closing panes, or `swarm forget` on a swarm that is working.
- Prefer detach + attach. A stopped swarm comes back with `hivey swarm relaunch <slug>`
  (agents continue their conversations).
- Confirm before anything outward-facing (Slack posts, GitHub repos); the GitHub addon already asks.
- Never run `hivey integration install` (it rewrites shared agent hooks). `hivey update` is safe
  (builds from the user's hivey clone, hands sessions off live); `--check` pushes, so ask first.
- Secrets: never write tokens into files or prompts; plugins read them via `token_command`
  (e.g. envsave). Key *names* are fine.
- **Machine-specific changes go in EXTRA files, never in what hivey updates.** hivey's repo,
  skills and commands are rewritten by `hivey update`. A user's own additions for this machine
  go in `EXTRA_AGENTS.md` in the hivey repo (next to `AGENTS.md`, git-ignored) or
  `EXTRA_SKILL.md` in a hivey skill's folder; both are read automatically and never touched by
  updates. When the user wants to change how hivey or a hivey skill behaves on their machine,
  write it there.
- **Safety hooks** (`hivey safety on|off`, settings → safety; on by default): block destructive
  commands, history rewrites, `curl | sh`, secret access and hand-edited lockfiles for Claude
  Code agents. When one blocks you, ask the user; never work around it, and never turn safety
  off yourself.
- **Docs: Context7 first.** For any library, framework, SDK, API, CLI or cloud service, look the
  docs up with the `hivey-context7` skill (current docs in seconds, no MCP needed) before a web
  search or your memory, and write the same rule into every agent brief you create.
- **Skills, agents and swarms you create are saved with skylls** (if `skylls --version` works):
  look for existing ones first (`skylls --json find <words> --limit 5`, also `agents find`,
  `swarms find`); after creating one, offer `skylls push <skill folder>`, `skylls agents push
  <agent folder>` or `skylls swarms push <swarm folder>` and run it only with the user's yes.
  Share (`skylls share … @user`) only when asked; never `--skip-scan`.

## Sessions: start, attach, detach, close

Each project can have its own session (server + its swarms).

| Want | Do |
|---|---|
| open hivey (default session) | `hivey` |
| per-project session | `hivey --session <name>` (start or attach) |
| list sessions | `hivey session list` |
| **detach** (leave, everything keeps running) | `⌥Q` or `ctrl+b` then `q` in the hivey terminal |
| re-attach | `hivey session attach <name>` / `hivey` |
| **stop** a session (agents stop too, ask first) | `hivey session stop <name>`; default: `hivey server stop` |
| delete a stopped session | `hivey session delete <name>` |

Target a session from outside it: `hivey --session <name> <command>` (e.g.
`hivey --session test-project swarm list`). Inside a hivey pane, commands go to that session.

Keys (after `hivey swarm setup`): `⌥S` swarms picker, `⌥M` master, `⌥A` all agents, `⌥I` info,
`⌥L` message log, `⌥F` / double-click a pane title = zoom, `⌥Q` quit. The `ctrl+b` prefix keys
still work. If `⌥` types symbols, the terminal must send Option as Meta (Terminal.app: Profiles →
Keyboard → "Use Option as Meta key"; iTerm2: Profiles → Keys → Left Option = Esc+).
Mouse: click a swarm in the sidebar → focuses its master; hover → info card; right-click an
agent (or its row in the swarms list) → New session right/below (a second session of it beside it: `hivey swarm session <pane>`)
or New session in worktree (`--worktree`: own git branch/worktree, merged back into the agent's
folder when that agent exits; conflicts abort the merge; `hivey swarm session --finish <worktree>`).

## Swarms

```bash
hivey swarm new "<task>"                      # the swarm creator designs + launches it (asks first)
hivey swarm new --agent "<task>"              # one solo agent in this folder (agent creator)
hivey swarm providers [--default <id>]        # swarm / agent creators; * = used (settings → plugins)
hivey skills [guide|add|find|online|providers]  # new agents' skills: skylls + skills.sh (settings → skills)
hivey swarm list [--json]                     # swarms, agents, roles, states, queued messages
hivey swarm info [<slug>]                     # agents, Slack channel, vault, addons, budget, tasks…
hivey swarm master [<slug>] [--focus]         # the master pane (focus it)
hivey swarm pause|resume <slug>               # hold / release message delivery
hivey swarm relaunch <slug> [<agent>...]      # restart agents (resume conversations) + dead addons
hivey swarm relaunch <slug> --addons-only     # only reopen addons; --fresh: new conversations
hivey swarm register <root> | unregister <slug>  # (alias import / forget; files kept)
hivey swarm directory [--json]                # every swarm + solo agent: what it does, skills,
                                              # tools, busy/idle, address (<slug>/master)
hivey swarm profile <slug> --description "…" --skills a,b --tools x,y   # set its entry
```

Lower level (what providers call): `hivey swarm launch <root> --slug S <agent>... [--models a=sonnet]
[--kinds b=codex,c=grok,d=agy] [--addon ID]... [--channel C0…] [--heartbeat 15m --heartbeat-task "…"]
[--budget-min N] [--kickoff "…"]`. Run it from the pane that should become the master.
Each agent runs on Claude Code unless `--kinds` (or `--kind` for `--solo`) says `codex`, `grok`
or `agy` (Antigravity, Gemini). A Claude agent with model `deepseek` (DeepSeek V4.1 Flash 1017) or
`openrouter:<id>` runs Claude Code on OpenRouter: launch writes its `.claude/settings.local.json`,
and the key comes from `key_command` in `~/.hivey/openrouter.json` (else `$OPENROUTER_API_KEY`).
Model `muse` runs it on Muse Glimmer 30B (MLX 6-bit, `~/models/muse-glimmer-30b-mlx-6bit`) on this
computer: launch starts `mlx_vlm.server` on 127.0.0.1:8092 if it isn't up (log
`~/.hivey/logs/muse-server.log`; ~25 GB of memory, 131k context, slow first turns, free).
They all read the CLAUDE.md you write: launch links `AGENTS.md`
(and `GEMINI.md` for agy) to it. Per-CLI flags: `--claude-args`, `--codex-args`, `--grok-args`,
`--agy-args` (defaults run them unattended). Pick the CLI per agent with the user: Claude Code
for most work, Codex for code review and a second opinion, Grok for X/web research, agy for
fast cheap tasks and image generation.

Scheduled check-ins (wake the master, or `--to AGENT`, with a task):
```bash
hivey swarm schedule add <slug> --every 30m "Check progress; unblock anyone stuck"
hivey swarm schedule add <slug> --at 09:00 --id morning "Morning status report to the user"
hivey swarm schedule list|remove|run [<slug>] [<id>]
```

Fresh review (swarms and solo agents; no critic agent): every deliverable is reviewed by N
one-shot critics in parallel, each a `claude -p` run with an empty context and no saved session
that reads only the spec, the artifact and the check, then exits. Set N per swarm or agent:
```bash
python3 <this skill>/scripts/fresh_review.py config <swarm root | agent folder> \
    [--critics N] [--model sonnet] [--rounds 3]        # no flags: show; --critics 0: off
```
Swarm owners start it with `swarm_tasks.py submit <ID> --as <agent>`; solo agents with
`fresh_review.py run --folder .`. Reviews land in `.swarm/reviews/` or `.agent/reviews/`.

Comms limits (per swarm, against floods and over-discussion; the human and hivey are never
limited): messages per agent per minute, wake-ups per agent pair, wake-ups per agent per hour
(then saved as FYI), `@all`/`@role:` broadcasts per hour, the same text twice dropped, and
what the Slack relay mirrors:
```bash
hivey swarm comms <slug>                                  # show (defaults: 10/min, 6 per pair
                                                          # per 5 min, 30/h, 4 broadcasts/h, 10 min dedupe)
hivey swarm comms <slug> --preset quiet|normal|chatty     # or single flags, e.g. --hourly-wakes 12
hivey swarm comms <slug> --slack human|off               # Slack gets only messages to/from the user
```
`hivey swarm launch … --comms-preset quiet` sets it at launch.

Messages (delivered when the target is idle; `--fyi` never wakes; `--urgent` now):
```bash
hivey msg send <agent|@all|@role:worker|@masters|<swarm>/<agent>|human> "text" [--fyi|--urgent] [--swarm S]
hivey msg inbox [--agent S/A]      hivey msg log [--swarm S] [--limit N]      hivey msg compose
```

Panes/agents (herdr layer): `hivey pane list`, `hivey pane read <pane> --source visible`,
`hivey pane send-text <pane> "…"` + `hivey pane send-keys <pane> enter`, `hivey agent list`.

## Plugins (addons)

```bash
hivey plugin list                               # installed, enabled, source, config dir
hivey plugin link <dir>                         # a local plugin folder (edits apply on reopen)
hivey plugin install <owner/repo[/subdir]> [--ref R]
hivey plugin enable|disable|unlink|uninstall <id>
hivey plugin config-dir <id>                    # where its config.json lives
hivey plugin log <id>                           # its command logs
hivey swarm addon <slug> <id>[:<pane>]...       # open addons in a running swarm
hivey swarm launch … --addon <id>               # open them at launch
```

Bundled in the repo's `plugins/` (linked by `install.sh` and `hivey migrate`): the eight
`hivey.*` ones. Check `hivey plugin list` / `hivey swarm providers` for others the user added.

| id | what |
|---|---|
| `hivey.slack-relay` | Slack ⇄ bus bridge (config `token_command`, channel per swarm) |
| `hivey.dashboard` | agents, states, tokens per agent, active time vs budget, tasks, messages |
| `hivey.github` | product + swarm repos, asks before creating anything |
| `hivey.team-template` | example setup provider (builder + critic); copy it |
| `hivey.swarm-creator` | Swarm creator: a coordinator runs the `hivey-swarm-creator` skill and designs a team for any task (always there) |
| `hivey.agent-creator` | Agent creator: a designer runs the `hivey-agent-creator` skill for one solo agent (always there) |
| `hivey.skills` | built-in skills plugin: how creators pick, find and install each agent's skills (`hivey skills guide`) |
| `hivey.swarm-watcher` | blocked / stopped / stalled / gone workers and time-budget alerts to the master (`hivey msg`), plus a Gantt dashboard page |

**Creating a swarm or agent: always ask the user three things first** (one question each, then
act on the answers):
1. **Name?** Suggest one from the task; normalize to `[a-z][a-z0-9-]{0,31}`. It's the one name
   used everywhere: the swarm/agent slug (`--slug`) and its Slack channel `#<name>`. Never
   pick a different name for either.
2. **Slack channel?** (see below)
3. **Obsidian wiki memory?** A vault where it keeps what it learns, always inside the swarm's
   or agent's own folder: `<folder>/<slug>-wiki` (Obsidian lists vaults by folder name), so the work and its knowledge can be shared as one
   folder. Never ask where the user's Obsidian is. Create it with the `hivey-create-wiki` skill
   (`<slug> --in <swarm root or agent folder> [--agent <agent folder>]…`; it tailors the vault to
   the agents' briefs), or plainly with `python3 <this skill>/scripts/new_wiki.py <slug> --root
   <swarm root or agent folder> --agent <agent folder> [--agent …] --about "<one line>"` (a
   team: one vault, every agent folder linked with a relative path). Do it after the agents' CLAUDE.md files exist, and tell the user the vault
   path.
   New vaults copy the theme and Style Settings of the vault remembered as `look_from` in
   `~/.hivey/wiki.json` (set it once with `--look-from <their main vault>`); on first open
   the user must click "Turn on community plugins" for the folder colors to show.

## Slack

```bash
hivey slack connect [--force]     # once per machine, in a terminal: Slack app + bot token (hidden)
hivey slack status                # connected? workspace, bot, missing scopes
hivey swarm launch … --slack      # new swarm/agent with its own channel #<slug> + Slack relay
hivey slack add <slug>            # channel for one that's already running
hivey home setup --slack          # #hivey for the hivey agent
```
New channels invite the user (relay config `invite`: their Slack member id, set by `hivey slack
connect` or worked out from shared channels), so they appear in their Slack at once.
**Before creating a channel, check Slack is connected:** `hivey slack status`. Not connected →
ask the user to run `hivey slack connect` first (once; the token stays saved, and hivey, its
relays and the creators all use it), don't try and fail.
**Rule for every agent and swarm:** a Slack channel you create must be visible to the user
right away. Create channels only through hivey (`--slack`, `hivey slack add`, `hivey home
setup --slack`), which invites them; if one was made another way, make sure the user is in it
(`hivey slack add <slug>`) before saying it's done.
When creating a swarm or agent, ask the user whether it should get a Slack channel. Never ask
for the Slack token in chat: the user types it into `hivey slack connect`.
**Slack is human ↔ agent only.** The relay brings the user's Slack messages to the master and
posts messages to `human` only while the user is talking there (their last message to the swarm
came from Slack, in the last 3 hours; one from the hivey app ends it): the user starts Slack
conversations, agents never do. Agents talk to each other on hivey's local bus (`hivey msg send`),
never through Slack. The master pane of an agent or swarm with a channel is always named
**slack**: it's the pane the user's Slack (and pet) messages wake, so keep side work in the
space's other panes and that pane's history small. When the slack pane is gone and a message
from the user arrives, hivey reopens it (`hivey swarm relaunch <slug> <master>`, continuing its
conversation). Quiet mode doesn't hold replies in a channel while the user is talking there
(a message in the last 30 minutes). hivey keeps the slack pane in the leftmost column of its
tab (it swaps it left every few seconds).
Relays don't poll Slack once Socket Mode is set up (`hivey slack connect --socket`, the app's
`xapp-` token): one connection (socket_hub.py, log `~/.hivey/slack-events/hub.log`) receives
every channel's messages instantly; without it relays poll each channel every minute.

## Cloud agents (`hivey cloud`)

Claude Code cloud sessions (each on its own VM, in parallel) and scheduled cloud tasks that carry
the user's setup. Cloud sessions only see the repo, so hivey pushes a `hivey-cloud/<name>` branch
(this commit + a generated `.claude/` bundle; `hivey-cloud-schedule` for scheduled tasks) and
starts from it. What goes in is listed per repo in `.hivey/cloud.toml` (`hivey cloud init`):
hivey-* skills, chosen skills/commands/agents/plugins, user MCP servers, `~/.claude/CLAUDE.md`
(as `.claude/rules/hivey-cloud-global.md`), safe settings, and EnvSave keys.
```bash
hivey cloud setup                 # once, in a terminal: age key (private half → clipboard only)
hivey cloud init                  # .hivey/cloud.toml in this repo
hivey cloud secrets               # network secrets → paste into claude.ai one by one (clipboard)
hivey cloud run "<task>" [--name n] [--model M] [--effort E] [--base REF] [--pr-base B] [--upload]
hivey cloud run --job J --issue N --base job/J --pr-base job/J --model M   # one agent per GitHub issue
hivey cloud issues --label job:J --job J [--max 3] …   # one agent per open labelled issue
hivey cloud status [--job J] [--json]            # working / pushed / pr-open / merged per agent
hivey cloud send <session> "<msg>" | pull <session> | list
hivey cloud schedule "<when>" "<task>"           # scheduled cloud task (confirm in Claude)
hivey cloud refresh | bundle [--out DIR] | clean [--yes]
hivey cloud test [--secret es_...]               # throwaway self-test agent in the cloud
hivey cloud remote-control on|off # hivey's Claude agents start with Remote Control (phone/web)
```
Secrets: `kind = "encrypted"` → age-encrypted into the branch, decrypted in the session with the
environment's `HIVEY_CLOUD_AGE_KEY`; `envsave get es_...`, `envsave.get()` and `$NAME` then work
through a shim. `kind = "network"` → a claude.ai network secret the proxy adds for its host (the
VM never sees it). hivey reads values with `envsave get es_...` (no Touch ID). Never ask for
secret values in chat. Not in the cloud: plugins as such (their skills/MCP are copied), global
hooks, MCP servers that run a file from the Mac or need an OAuth sign-in (use a claude.ai
connector), hivey's bus and Slack relays. The model pinned with `--model` applies in the cloud;
`--effort` is passed but cloud sessions may keep their default effort.

To split a job into GitHub issues and have one cloud agent per issue hand in a pull request that
you check and merge into a job branch, use the `hivey-job-creator` skill (plan, briefs, tests
first, waves, `job.py check|merge|wait|finish`, one final PR for the user).

## Desktop pet (macOS)

```bash
hivey pet                         # chosen pet, running or not, the pets to choose from
hivey pet use hivey-h|hivey-dot|hivey-prompt   # switch (built the first time, ~1 min)
hivey pet off                     # no pet
hivey pet choose                  # interactive picker (also ⌥P, and the hivey app's ⚙ Settings → Pet)
```
Clicking the pet opens a chat box: it sends `hivey msg send hivey/master "…"` (from `human`);
the hivey agent's `hivey msg send human` reply appears in the pet's bubble, spoken.
The pet shows while a hivey window is open (it appears with the first window and quits
~6s after the last one closes). It watches hivey (swarm starts, working, finished, needs you, messages incl. Slack) and
says the important ones aloud; right-click it for Switch pet / Turn off pet / Speak aloud.
Sources: `pets/<id>/` + `pets/shared/HiveyWatch.swift` in the hivey repo. Only switch or turn
it off when the user asks.

## Quiet mode

```bash
hivey quiet on|off                # also hivey menu → quiet mode on/off; `hivey quiet`: status
hivey quiet schedule 22:30-6:45|off  # on and off by itself every day (also settings → quiet)
hivey voice quiet 22-8            # or: no voice every night at those hours (voice only)
```
Voices: `hivey voice` (who speaks agents' `DONE:` summaries: tts, say or off; default the best
one installed). The local Kokoro voices are optional: `hivey voice install` (or picking one in
settings → voice, which opens the hivey.tts plugin's install tab) installs the `tts` tool.
While on (`~/.hivey/quiet` exists): nothing is spoken (pet, agents' summaries), hivey plays no
notification sounds or terminal bell. Agents keep working, and Slack → agents still works.
Slack gets agents' replies only while the user is talking to them there (their last message came
from Slack, in the last 3 hours); otherwise they stay in the hivey app.
The schedule (`~/.hivey/quiet.json`) is switched by the hivey server at the start and end of its
times (any minute); a switch by hand lasts until the next start or end. Only turn it on or off, or change the
schedule, when the user asks.

## The hivey agent (`hivey home`)

An always-on Claude in `~/.hivey/agent` (solo agent `hivey`, ⬢ mauve, first space): the user's
main way into hivey, also from Slack `#hivey` (relay addon). It uses this skill to launch and
check swarms and agents. While enabled, the server of its session restarts it when it's gone.
```bash
hivey home                       # status: running?, session, model, Slack channel
hivey home setup [--slack] [--model M] [--force]   # create/refresh it in THIS session
hivey home start | enable | disable
hivey msg send hivey/master "…"  # talk to it from anywhere
```
Settings: `~/.hivey/config.json`; its brief: `~/.hivey/agent/CLAUDE.md` (kept on setup unless
`--force`); hivey's config: `~/.hivey/config` → `~/.config/hivey`.

## Solo agents

A solo agent is a swarm with one member that is its own master: own space, ★ teal row in the
sidebar, messages, schedules and heartbeats like a master. Create one from the folder it will
live in: `mkdir -p <folder> && cd <folder> && hivey swarm new --agent "<task>"` (the agent
creator chosen in settings → plugins, else the built-in `hivey.agent-creator`). The designer
pane stays; close it once the agent runs. Lower level: `hivey swarm launch <folder> --slug S --solo
[--model M] [--kind codex|grok|agy] [--description … --skills … --tools …]`. Relaunch with
`hivey swarm relaunch <slug>` (new space if its pane is gone).

**Talking across swarms/agents:** only masters (and solo agents) may message another swarm,
`hivey msg send <slug>/master "…"`. Agents check `hivey swarm directory` first, **ask the user
before sending any work**, and don't disturb entries marked busy.

An addon whose process exits (e.g. `q` in the dashboard) is reopened with
`hivey swarm addon <slug> <id>` or `hivey swarm relaunch <slug> --addons-only`. Plugin code
changes apply when its pane is reopened.

## Create a new plugin

A plugin is a folder with `herdr-plugin.toml` + any program. Two kinds matter for swarms:

**1. Addon (a pane in each swarm's space):** relays, dashboards, monitors.
```toml
id = "me.my-addon"
name = "My addon"
version = "0.1.0"
min_herdr_version = "0.9.0"
platforms = ["linux", "macos"]

[[panes]]
id = "relay"            # default entrypoint; others are opened as me.my-addon:<pane>
title = "my addon"
placement = "split"
command = ["sh", "-c", "exec python3 \"$HERDR_PLUGIN_ROOT/main.py\""]
```
It runs in the swarm root with `HIVEY_SWARM_ROOT`, `HIVEY_SWARM_SLUG`, `HIVEY_SWARM_CHANNEL`,
`HERDR_BIN_PATH`, `HERDR_PLUGIN_CONFIG_DIR`, `HERDR_PLUGIN_STATE_DIR`.
- Read the roster: `<root>/.swarm/agents.json`; live states: `hivey swarm list --json`.
- Outside → agents: `"$HERDR_BIN_PATH" msg send <to> "text" --swarm "$HIVEY_SWARM_SLUG" --from human`.
- Agents → outside: tail `<root>/.swarm/bus.jsonl` (`"ev":"msg"` lines; skip `copy: true`).
- Keep state on disk, never exit on network errors. Full contract: `plugins/README.md`.

**2. Setup provider (designs a swarm for `hivey swarm new`):** a pane with `id = "setup"`.
It reads `HIVEY_SETUP_TASK` / `HIVEY_SETUP_CWD`, then: design the team (confirm with the user) →
write `<root>/<agent>/CLAUDE.md` → `hivey swarm launch <root> --slug … <agents>` from its own pane
→ `hivey swarm accept-trust --pane "$HERDR_PANE_ID" &` → `exec claude …` (it becomes the master).
Walkthrough: `docs/hivey-providers.md`; template: `plugins/team-template/`.

Workflow for a new plugin:
1. Copy the closest example (`plugins/dashboard`, `plugins/slack-relay`, `plugins/team-template`)
   to a new folder; change `id`, `name`, the pane `command`.
2. Unit-test the pure parts (`python3 -m unittest`), like the examples' `test_*.py`.
3. `hivey plugin link <dir>`, then try it on a small swarm (Haiku models, short budget):
   `hivey swarm addon <slug> <id>` or `hivey swarm new --provider <id> "<task>"`.
4. Check `hivey plugin log <id>` if the pane dies.

## Troubleshooting

- **A feature is missing in one session** (no click-to-master, no swarm summary row/hover info,
  "config.toml has unknown keys" banner): that session's server predates the binary. Compare
  `ps -o lstart= -p <pid>` with `ls -l ~/.local/bin/hivey`; find the pid with
  `lsof -U | grep sessions/<name>/herdr.sock`. Fix, after asking: a live handoff keeps agents
  running: `python3 <this skill>/scripts/handoff.py <name>` (or stop + `hivey swarm relaunch`).
- **`ctrl+b q` / `⌥Q` don't quit:** check `[keys] detach` in config.toml; it should be
  `["alt+q", "prefix+q"]` (rerun `hivey swarm setup`), then `hivey server reload-config`.
- **`⌥Q` types a symbol (œ) / hivey doesn't close:** the terminal doesn't send Option as Alt.
  Tell the user: `ctrl+b` then `q` always works, or close the terminal tab (agents keep
  running); to fix ⌥ keys set "Use Option as Meta" (Terminal.app Profiles → Keyboard; iTerm2
  Left Option = Esc+; Ghostty `macos-option-as-alt = true`).
- **The desktop pet doesn't leave:** a hivey window is still open. `ls ~/.hivey/windows` lists
  them (one file per window, named by pid; `ps -o tty=,command= -p <pid>` shows the terminal).
  The pet quits ~6s after the last one closes and comes back with the next `hivey`.
- **Agent shows blocked:** it's waiting on a dialog: `hivey pane read <pane> --source visible`.
- **Messages not delivered:** `hivey swarm list` (✉ queued), is the swarm paused?
  `hivey msg log --swarm <slug>`.
- **Update this skill:** `hivey skill install` (it ships inside the hivey binary, with the
  `hivey-*` skills next to it, in `~/.claude/skills/` for Claude Code and `~/.agents/skills/`
  for Codex: `hivey-create-wiki` and the wiki skills hivey-wiki-ingest, hivey-wiki-query,
  hivey-wiki-lint, hivey-wiki-log, hivey-wiki-list (`/name` in Claude Code, `$name` in Codex);
  source `skills/hivey*/` in the repo).
- **Migrate an older install:** `hivey migrate` (`--dry-run` to preview; `./install.sh` runs
  it, `hivey update` doesn't: run it yourself after an update): the hivey-* skills; old copies they replaced (wiki-ingest, …,
  agents-create-wiki, the old hivey-wiki-* commands, hivey skills in `~/.codex/skills`) moved to
  `~/.hivey/old/`; wikis `<folder>/obsidian/` → `<folder>/<name>-wiki/`
  with every CLAUDE.md, `~/Obsidian` link and Obsidian's vault list repointed (quit Obsidian first).
- **Install / update hivey:** first install from a clone: `./install.sh`. Update: `hivey update`
  (latest hivey and its skills, installed, running sessions handed off live; prints old → new
  version), then `hivey migrate` when you choose (`HIVEY_UPDATE_MIGRATE=1 hivey update` does both).
  Maintainer: `hivey update --check` (merges herdr, tests, asks before push + install).
