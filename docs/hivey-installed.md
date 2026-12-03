# What hivey installs on a computer

Everything `./install.sh` puts on a computer the first time, and what `hivey update` keeps
current. On any machine, `hivey installed` prints the same list from the real files.

Rule: everything hivey installs for Claude Code and Codex is named `hivey` or `hivey-<name>`
(skills, commands, hooks, agents) and every plugin is `hivey.<name>`, flat in the usual
folders (Claude Code finds skills only one level deep, so nothing is nested). The user's own
files are never touched. `hivey migrate` (run by `install.sh` and `hivey update`) moves copies
an older version left behind to `~/.hivey/old/`, never deleting them.

Status: **now** = in hivey today; **next** = the port of the swarm and agent creators, not
shipped yet.

## Program

| What | Where |
|---|---|
| `hivey` | `~/.local/bin/hivey` (`HIVEY_BIN_DIR` to change) |

| hivey app | `~/Applications/hivey.app` (macOS; built from `superapp/` by `scripts/build-app.sh`, which `hivey update` runs when the app changed); `hivey app` or hivey menu → app opens it |

`hivey --agent [claude args…]` starts Claude Code in the hivey agent's folder (`~/.hivey/agent`).

## Coding agents (offered, then linked to hivey)

`install.sh` checks each one. A missing one is offered (Claude Code by default yes, the others
no); each one found gets its hivey integration (`hivey integration install <target>`), a hook
that tells hivey whether its panes are working, idle or blocked.

| Agent | Command | Installed with | hivey integration |
|---|---|---|---|
| Claude Code | `claude` | `bun`/`npm install -g @anthropic-ai/claude-code`, else `curl -fsSL https://claude.ai/install.sh \| bash` | `~/.claude/hooks/herdr-agent-state.sh` |
| Codex | `codex` | `bun`/`npm install -g @openai/codex` | `~/.codex/herdr-agent-state.sh` |
| Antigravity (Gemini) | `agy` | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `~/.gemini/config/hooks/herdr-agent-state.sh` |
| Grok | `grok` | `curl -fsSL https://x.ai/cli/install.sh \| bash` | `~/.grok/hooks/herdr-agent-state.sh` |

These come from herdr's agent integrations and keep herdr's name (`herdr-agent-state.*`), so
they stay in step with herdr's updates.

## Skills

In `~/.claude/skills/`, and `~/.codex/skills/` when Codex is set up (`hivey skill install`).

| Skill | What it does | Status |
|---|---|---|
| `hivey` | operate hivey: sessions, swarms, plugins, messages, troubleshooting; scripts `new_wiki.py`, `handoff.py` | now |
| `hivey-create-wiki` | create the `<name>-wiki` Obsidian vault of an agent or a swarm | now |
| `hivey-job-creator` | split a job into small tasks, each a GitHub issue with a brief and acceptance tests the coordinator writes first; one Claude Code cloud agent per issue (`hivey cloud run --job --issue`, model per task via model-picker), each PR checked (`job.py check`: tests in a clean worktree, protected tests, no bundle files) and merged into `job/<name>`, then one final PR; scripts: `job.py` | now |
| `hivey-dashboards` | add, list, edit and remove the dashboards on the agent fleet page's 🖥 Dashboards tab from any agent (`hivey agent-map dashboard …`); agents register the dashboards they build | now |
| `hivey-context7` | current docs for any library, API or CLI in seconds (Context7 web API; every agent's first stop for docs) | now |
| `hivey-codex` | run a task with Codex headless (`codex exec`): models, sandbox, review, resume | now |
| `hivey-agy` | run a task with Antigravity / Gemini (`agy`) headless; runner `scripts/agy_run.py` | now |
| `hivey-grok` | run a task with Grok (`grok`) headless; runner `scripts/grok_run.py` | now |
| `hivey-agent-map` | map what runs on the computer (cron, launchd, hivey agents, headless runs), tokens and estimated cost per agent/provider, failing jobs, how agents feed each other, drawn with archify; nightly report (`hivey agent-map nightly`, Claude Haiku) shown in the agent fleet page's 📊 Jobs tab (also `hivey agent-map open`); the agent fleet (`hivey agent-map fleet` or `fleet`, hivey menu → app, one page with Agents · Tasks · Board · List · Jobs · Dashboards · Self-improve tabs; 📋 Tasks is the 3D room with one card per task you started in the last 1, 3 or 7 days: a short title of what you asked (the one the agent wrote with `hivey task start`, else Haiku's), which agent is on it and where it stands, paused ones too; the Dashboards tab lists your agents' dashboards on the left and shows the one you pick in a frame, with optional login tokens and topic folders (`scripts/dashboards.py`)): every live agent as an animated robot at a workstation on a 3D spaceship, one ship per hivey session (Three.js r160 and its post-processing vendored; CC0 models: RobotExpressive and Kenney Space/Space Station kits; 10 MusicGen electronic space tracks (a new one each time or always one); the CEO on the captain's bridge; `scripts/fleet/`), its current job read from its terminal and session log and refreshed every minute and summed up by Claude Haiku (only agents whose status changed; all changed terminals every 5 minutes) while the page is open, context and compact/clear advice, click to open it in hivey; `hivey_spend.py` is the spend log scripts call after direct API calls (`~/.hivey/spend/ledger.jsonl`); `hivey agent-map context` shows or sets each agent's context window (standard or 1M, in the agent's `.claude/settings.json`); data in `~/.hivey/agent-map/` | now |
| `hivey-swarm-creator` | design a swarm with the user (each agent on Claude Code, Codex, Grok or agy), write the briefs, make the wiki, launch it; scripts: task board, house rules, agent setup, swarm done gate (Stop hook registered per agent) | now |
| `hivey-agent-creator` | design one long-lived agent with the user (any of the four CLIs), write its brief, make its wiki, launch it; scripts: agent setup, done gate, resume context | now |

Also installed globally: `find-skills` (skills.sh), which creators use to find skills an
agent needs.

## Tools and their skills

`install.sh` installs each tool when it is missing, then its global Claude Code skill (an
existing skill is left as it is). `hivey installed` shows whether each is there.

| Tool | Installed with | Skill | What for |
|---|---|---|---|
| `skylls` | its installer, `bash -c "$(curl -fsSL https://raw.githubusercontent.com/jcsancho/skylls/main/install.sh)"` (asks its own questions; needs `gh auth login`) | `~/.claude/skills/skylls` (`skylls agent-skill -g -a all`, also Codex and Gemini) | the skills library: creators find, save and share skills, agents and swarms |
| `envsave` | `bun`/`npm install -g @envsave/cli` | `~/.claude/skills/envsave` (`envsave install-skill --global`) | secrets by opaque id, never in code; the vault needs `envsave activate` and `envsave init` |

## Commands (Claude Code)

In `~/.claude/commands/`.

| Command | What it does | Status |
|---|---|---|
| `/hivey-wiki-ingest` | add a source to the wiki of the agent or swarm you are in | now |
| `/hivey-wiki-query` | answer a question from that wiki | now |
| `/hivey-wiki-lint` | health check of that wiki | now |
| `/hivey-wiki-log` | its latest log entries | now |
| `/hivey-wiki-list` | that wiki, or every wiki with `--all` | now |

`/hivey-create-wiki` is the skill above.

## Hooks

Registered in `~/.claude/settings.json` (Codex: `~/.codex/hooks.json`).

| Hook | What it does | Status |
|---|---|---|
| `~/.claude/hooks/herdr-agent-state.sh`, `~/.codex/herdr-agent-state.sh` | tell hivey whether each agent is working, idle or blocked (from `hivey integration install` or the first-run prompt) | now (herdr's name, kept on purpose) |
| `~/.claude/hooks/hivey-agent-stop.py` (Stop) | speak an agent's `DONE:` line with `hivey voice` (workers stay silent) | now |
| `~/.claude/hooks/hivey-task-log.py` (UserPromptSubmit, Stop) | write each prompt (yours, from another agent, or other) and each turn end with its `DONE:` words to the task log `~/.hivey/tasks.jsonl`, next to the titles agents write with `hivey task start "<title>"` / `hivey task done`; the agent fleet's 📋 Tasks board reads it. No tokens, never blocks | now |
| `~/.claude/hooks/hivey-ask-mirror.py` (AskUserQuestion before/after, UserPromptSubmit, Stop) | write the question an agent waits on in its terminal to `~/.hivey/questions/<session log>.json` and remove it once answered, so the hivey app's rich chat shows it with its options as buttons (Claude Code often logs the question only after the answer). No tokens, never blocks | now |
| `~/.claude/hooks/hivey-safety.py` (Bash, Edit, Write, Read) | hivey's own safety check: blocks destructive commands, history rewrites, `curl \| sh`, secret access and hand-edited lockfiles; on by default, settings → safety / `hivey safety on\|off` | now |
| `~/.claude/hooks/hivey-secret-scan.py` (Bash) | block a `git commit` that contains secrets; same safety switch | now |
| `~/.claude/hooks/hivey-swarm-guard.py` (Bash, Read, Edit, Write, Grep, Glob) | swarm isolation: a worker can't open or search another agent's folder, the coordinator's notes or the raw message log; paths sent to it in a message stay open. Does nothing outside swarm workers; off per swarm with `"isolation": false` in `.swarm/agents.json`, per session with `HIVEY_ISOLATION=off` | now |

## Claude Code settings

| Setting | What it does | Status |
|---|---|---|
| `"advisorModel": "fable"` in `~/.claude/settings.json` | turns on Claude Code's advisor (a stronger reviewer model) in every Claude Code session. Set once per computer by install/update (`~/.hivey/advisor.json` records it); a value already there is kept, and removing the key turns it off for good | now |
| `~/.claude/rules/hivey-rich-chat.md` | a rule every Claude Code agent and chat loads: answers shaped for the hivey app's rich chat (labelled items as cards, numbered options and quoted replies as one-click answer buttons, yes / no questions, the DONE line last). Kept current by install/update; delete its first line to keep your own edits | now |
| `~/.claude/rules/hivey-communication.md` | a rule every Claude Code agent and chat loads: answer first, plain short sentences, default word limits per kind of answer (30–100 words for simple questions up to 300–600 for complex analysis), a silent self-review before replying. The limits apply to chat answers, not to files or deliverables. Kept current by install/update; delete its first line to keep your own edits | now |

Installing or updating replaces older hooks they cover (a damage-control folder,
`secret_scan.py`, `agents_stop.py`): unregistered, files moved to `~/.hivey/old/`. The
user's other hooks stay as they are. Source: `hooks/` in the repo.

## Plugins

Linked from the hivey checkout's `plugins/` (`hivey plugin list`).

| Plugin | What it does | Status |
|---|---|---|
| `hivey.slack-relay` | Slack ⇄ the agents' message bus | now |
| `hivey.dashboard` | agents, states, tokens, tasks, messages | now |
| `hivey.github` | product and swarm repos, asks before creating anything | now |
| `hivey.team-template` | example creator: a builder and a critic | now |
| `hivey.skills` | how creators pick and install each agent's skills | now |
| `hivey.swarm-creator` | the swarm creator: runs the `hivey-swarm-creator` skill | now |
| `hivey.agent-creator` | the agent creator: runs the `hivey-agent-creator` skill | now |
| `hivey.swarm-watcher` | tells the master when a worker is blocked, stopped, stalled or gone and when the time budget runs out; Gantt dashboard page | now |
| `hivey.cloud` | `hivey cloud`: Claude Code cloud sessions and scheduled cloud tasks with your skills, MCP servers, settings and EnvSave secrets (age-encrypted); `brew install age` | now |
| `hivey.tts` (macOS) | optional local voices: its pane runs `hivey voice install`, which installs the `tts` tool ([hivey-tts](https://github.com/jcsancho/hivey-tts), Kokoro voices, ~3 GB of models) only when you open it, e.g. by picking a Kokoro voice in settings → voice | now |

Plugins hivey replaced (`swarm.creator`, `agent.creator`, `swarm.watcher`, from the old /swarm and
/agent-creator skills) are unlinked by `hivey migrate`; a creator chosen in `swarm-setup.json` is
switched to hivey's. `hivey update` also links bundled plugins that are new.

## MCP servers

None. hivey installs no MCP server, globally or per agent, and needs none: docs come from the
`hivey-context7` skill (a plain web API every agent can call). An agent creator may give one
agent its own project MCP servers in `<agent folder>/.mcp.json`, only those its task needs and
only with the user's OK. MCP servers the user set up (Claude Code plugins, claude.ai
connectors, their own) are not hivey's and are never touched.

## Data and settings

| Folder | What's in it |
|---|---|
| `~/.config/hivey/` | `config.toml` (sidebar, keys), plugins, sessions, logs |
| `~/.hivey/` | the hivey agent (`agent/CLAUDE.md`, its wiki `agent/hivey-wiki/`), settings, Slack token, voice, wiki look (`wiki.json`), the task log (`tasks.jsonl`, `hivey task`), OpenRouter key command (`openrouter.json`, for `deepseek` agents), local model server log (`logs/muse-server.log`, for `muse` agents), `old/` |
| `~/.hivey/agent-map/` | agent map: `snapshot.json`, confirmed `links.json`, `reports/<date>/` (stats page and map of automated work, run log with each job's and agent's status and logs, Sessions page with interactive chat costs, each also for the last 24 hours in `1d/`, the 30 newest; `reports/latest`), `nightly.log`, `server.json` (the local page server `hivey agent-map open` starts on 127.0.0.1 for the Refresh button and the agent fleet), `reports/fleet/` (the agent fleet page, served at `/fleet/`, and `fleet.json`), `fleet-cache.json` (the fleet's last summary per agent), `fleet.log`, `offer.json` (the nightly-monitoring answer), `config.json` (the command that reads the `claude setup-token` token; never the token); spend log `~/.hivey/spend/ledger.jsonl` |
| `~/Library/LaunchAgents/com.hivey.agent-map.plist` | the nightly agent map run (macOS), only when you say yes: asked once at install or the first `hivey update` that has it; `hivey agent-map schedule install\|remove\|status` |
| `~/.local/state/hivey/` | which version is installed |
| `<agent or swarm folder>/<name>-wiki/` | each agent's or swarm's wiki, made when it is created |

## Claude Code in the hivey checkout

herdr's `AGENTS.md` (which `CLAUDE.md` links to) is over 300 lines, mostly herdr's maintainer and
release process. Claude Code's docs say to keep CLAUDE.md under 200 lines, so `install.sh` and
`hivey update` run `scripts/claude-code-setup.sh`, which sets up the checkout to load a short
digest instead. herdr's file stays unchanged. The templates are in `assets/claude-code/`.

| File (in the checkout, all git-ignored) | What |
|---|---|
| `CLAUDE.local.md` | the digest of `AGENTS.md` (git-ignored through `.git/info/exclude`); it imports `EXTRA_AGENTS.md` |
| `.claude/settings.local.json` | `claudeMdExcludes` for `CLAUDE.md` and `AGENTS.md`, added only when the digest is hivey's; other keys kept |
| `.claude/skills/hivey-agent-detection/` | the agent-detection procedure, loaded only when used |
| `.claude/rules/hivey-libghostty-vendor.md`, `hivey-herdr-docs.md` | rules loaded only when `vendor/` or the docs trees are touched |

Generated files carry a `hivey: generated` marker. A `CLAUDE.local.md` without it is the
user's own and is kept, and then `AGENTS.md` keeps loading.

## Machine-specific additions (never touched by updates)

| File | Read by | For |
|---|---|---|
| `EXTRA_AGENTS.md` in the hivey repo (git-ignored, created empty by `install.sh`) | every agent working on hivey, via `AGENTS.md` / `CLAUDE.md` (Claude Code: imported by `CLAUDE.local.md`) | this machine's own instructions |
| `EXTRA_SKILL.md` in a hivey skill's folder | that skill, via its `SKILL.md` | this machine's own additions to the skill |

hivey updates rewrite `AGENTS.md`, the skills and the commands; put local changes in these
files so they survive and never block `hivey update`.

The hivey agent's brief (`~/.hivey/agent/CLAUDE.md`) belongs to the user except for the
sections hivey marks (`<!-- hivey section: … -->` … `<!-- /hivey section: … -->`): every update
brings those to the current template (a brief from before a section was marked has it unmarked
under the same `## ` heading, which is replaced), adds missing ones before `## Notes`, and keeps
the old brief in `~/.hivey/old/agent-CLAUDE.md.<time>`. Everything outside the markers (Notes,
the wiki section, the user's own sections) is never changed.

## Never installed

XFlow, the old `agents_*` XFlow hooks, `agents_soul_loader`, archify.
