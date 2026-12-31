---
name: hivey-agent-map
description: "Map everything that runs on this Mac: scheduled jobs (cron, cron-catchup, launchd), hivey agents and swarms, headless claude/codex/grok/agy runs, with tokens and estimated cost per agent, model and provider (Claude Code, DeepSeek/OpenRouter, Codex, Grok, Anthropic API, Gemini), daily cost trends, failing jobs, what is running now, and how the agents feed each other (which job writes the Baserow table or folder another agent reads); drawn as an archify graph plus a one-page stats explainer. Also the spend log: hivey_spend.py records the tokens and cost of LLM API calls that scripts make directly. Use whenever the user asks what runs on their machine, which agents or jobs exist, what is running now, how much each agent or provider costs or how many tokens it used, cost or token trends, why a scheduled job failed, how agents are connected or feed each other, wants an agent map, architecture graph or dependency diagram of their automations, or wants to track or log the spend of their scripts and agents, even if they don't say hivey."
---

> Local additions: if `EXTRA_SKILL.md` exists in this skill's folder, read it too and follow it.
> It holds this machine's own additions; hivey updates never touch it, so put local changes
> there, never here.

# hivey agent map

One scan collects the facts; you confirm the links and draw them.

```bash
M=~/.claude/skills/hivey-agent-map/scripts
python3 -I $M/agent_map.py stats --days 7     # summary in the terminal + snapshot JSON
python3 -I $M/agent_map.py scan --days 30     # snapshot only: ~/.hivey/agent-map/snapshot.json
```

It reads, never changes: the crontab, `~/.config/cron-catchup/jobs.tsv` (and `cron-catchup.py list`
status), `~/Library/LaunchAgents` (non-Apple; `launchctl list` exit codes), each job's log (last
error line), `hivey agent list` plus stray claude/codex/grok/agy processes, and token use from
Claude Code transcripts (`~/.claude/projects`, which also hold the DeepSeek/OpenRouter and local Muse
agents hivey runs through Claude Code), Codex sessions, Grok `usage.json`, the claude-api-guard
ledger and the hivey spend log. It runs in about 2 s.

## Snapshot fields

- `jobs[]`: `name, kind (cron | cron (cron-catchup) | launchd), schedule, command, agent, status,
  last_run, log, log_modified, last_error`. `agent` is the agent folder the job runs in, if any.
- `live_agents[]`: `agent, cli, status (working/idle/blocked/done/running), where (hivey pane or pid,
  headless), cwd, role`.
- `usage`: `agents[]` (tokens, `cost_usd`, calls, models, providers; sorted by cost),
  `providers{}`, `models{}`, `kinds{}` (interactive vs headless vs api), `daily_cost_by_provider{}`,
  totals, `sources_without_tokens`.
- `nodes[]`: every job and agent folder (`~/agents/*`, `~/swarms/*`), with `llm_api`
  (`providers` it calls, the `unlogged` ones, `files`).
- `links_candidates.belongs_to[]`: jobs that run inside an agent's folder.
- `links_candidates.shared_stores[]`: a Baserow table (`baserow:table/<id>`) or data folder
  (`dir:~/X/posts`) named by two or more nodes, its `owner` (the node whose folder holds it) and the
  file that names it for each node (`evidence`).
- `links_confirmed[]`: links already confirmed (`~/.hivey/agent-map/links.json`).

Agent names come from folders: `~/agents/<n>` → `n`, `~/swarms/<n>` → `swarm:n`, `~/.hivey/agent` →
`hivey`, `~/projects/<n>` → `project:n`, `~/.claude/skills/<n>` → `skill:n`. Rename or group with
`~/.hivey/agent-map/agents.json` (`{"/path/prefix": "name"}`).

## Workflow

1. **Scan.** Run `stats` (default 7 days; Claude Code transcripts are purged after 15 days, so a
   longer window undercounts Claude Code). Tell the user the headline: total estimated cost, top
   agents, failing jobs, what runs now.
2. **Confirm the links.** Candidates are heuristic: a shared table or folder only shows that two
   nodes name it. For each `shared_stores` entry, read the evidence files (just enough lines) to
   decide who **writes** and who **reads** it, then save each real edge:
   `python3 -I $M/agent_map.py link <from-id> <to-id> --via "Baserow Tweets table" --evidence "<file:line>"`
   (node ids as in `nodes[]`, e.g. `cron:x-ai-agents-trends` → `agent:x-content`). Drop
   coincidences (a backup swarm, a path in a comment). Also add obvious edges the heuristic cannot
   see when the evidence is clear: a job that runs a skill (`claude -p "/github-trending"`), an
   agent brief that says it reads another agent's output. Ask the user only when the direction is
   really unclear. Confirmed links are reused next time, so later maps are fast.
3. **Draw** (archify, below).
4. **Offer the spend gaps.** For each node with `llm_api.unlogged`, offer to add one
   `hivey_spend.record(...)` line after its API call (see Spend log). These are the user's own
   scripts: show the change and get a yes per script; never touch them unasked.

## Drawing with archify

Needs the `archify` skill (`~/.claude/skills/archify`). Put both artifacts in
`~/.hivey/agent-map/reports/<YYYY-MM-DD-HHMM>/`, following archify's own SKILL.md (read it first:
schemas, `finalize`, repair rules).

- **The map: a `dataflow` diagram** (`map.json` → `agent-map.html`). The grid is at most 5 stages ×
  rows 0–4, so **25 nodes at most**. A layout that works: stages *Scheduled jobs* → *Raw data* (the
  stores jobs write: transcripts, Baserow tables) → *Pipelines* (jobs that read them) → *Knowledge &
  agents* (vaults/wikis, upstream agents) → *Agents* (the consumers), one row per domain (YouTube/wikis,
  X content, radars, trading, research swarms). Draw only confirmed links, labelled with what flows
  (≤ 17 characters: "top-20 tweets", "transcripts"). Fold the rest: a job that belongs to an agent
  merges into it ("+ nightly 03:15" in its sublabel), many similar jobs become one node ("12 trading
  jobs"), and unlinked housekeeping (git auto-commits, upgrades, purges) becomes one box ("8 housekeeping
  jobs"). **Every scanned job is on the map**: its own box, a group box or its agent's box, listed in that
  box's `map-meta.json` refs. The nightly run gives the model the jobs last night's map left out
  (`enhance.jobs_off_map`), and the map page names any still missing under its legend.
  **Node tags do not show at default zoom: put cost and status in the sublabel** ("$110 · posts → n8n",
  "launchd 04:30 · exit 1"). Put an agent that shares no data at a free cell where no line crosses it.
  Providers and totals go in cards (spend by provider and model, needs attention, spend gaps, not
  drawn), not as edges: agent → provider edges cross everything.
- **The stats: an `explainer` page** (`stats.archify.md` → `agent-stats.html`; conclusion first): total
  cost and tokens with the API-equivalent note in scope; cost by agent (`@chart type=bar` over an
  `agents.csv` you write from the snapshot, plus a table with calls, tokens and model); why the top
  spender costs what it does (`@facts`: cache reads, cache writes, output, fresh input, from its
  `usage.agents[]` entry and the prices); daily cost (`@chart type=line` over `daily.csv`); job health
  table (failing jobs and their last error); spend gaps (`@callout`) and a `- [ ]` checklist. Copy
  `snapshot.json` into the folder and cite it as `@source scan … path=snapshot.json`. **Do not embed
  the map** with `@diagram`: a map this dense fails the page's 10px readability check. Instead,
  describe the main links in a list and name `agent-map.html` (it sits in the same folder).
- Finalize each one: `finalize dataflow map.json agent-map.html --quality showcase --json` and
  `finalize explainer stats.archify.md agent-stats.html --json`. After a run that reached
  browser-check, rerun with a fresh `--out-dir review-<n>`. Recompute every number you quote from the
  snapshot (sums, shares, job counts by kind).

Lead your reply with links to both files and two or three findings (biggest spender, a failing job, a
surprising link). If archify is missing, give the stats as Markdown tables and the map as a Mermaid
`flowchart LR`, and say archify would render it properly.

## Nightly report, menu and schedule

```bash
hivey agent-map open                      # the latest report; builds the first one when none exists
hivey agent-map nightly [--model sonnet]   # a full report now (also: --no-llm, --open)
hivey agent-map schedule install [--at 06:30] [--model sonnet]   # | remove | status
```

- **Auto Mode:** on the agent in the middle of the fleet room, 🤖 Auto Mode → 1, 2, 4 or 10 h and an optional goal
  (or `hivey agent-map auto start <fleet id> --hours 2 --goal "…"`, or `--until 07:00` to end at a clock time;
  `auto extend <id> --until HH:MM` moves a running run's end and tells its supervisor). It opens a 🤖 autopilot tab in the agent's space:
  Claude on Fable (your subscription) in its own folder `~/.hivey/auto/<agent>/`, briefed by `scripts/autopilot_brief.md`
  to supervise the agent until the time is up. It sets the goal (`GOAL.md`) and a task list (a Claude spreadsheet
  artifact, else `TASKS.md`), makes sure the agent's folder has a GitHub remote (`auto remote`: a new private repo,
  pushed only after a gitleaks secret check; with none, a commit on a branch counts as done), asks the agent to save its Status, then `/clear`s it and switches it to Fable, and hands
  out the work: to the agent, to cloud workers (`hivey cloud run`, preferred for code in a GitHub repo) or to local
  worker panes in `workers/<name>/` (for local files, apps, the browser or secrets), each on the model the task needs.
  `scripts/automode.py watch` types an `[auto]` event into it whenever the agent or a worker finishes a turn or asks
  something, checks in after 25 quiet minutes and says TIME UP. It answers safe questions itself (files, tests,
  commits on branches, pull requests); publishing, deploying, merging to main, deleting, payments and messaging people
  wait for the user. When a goal is reached it sets the next one and keeps working: `auto done` refuses before the
  last 15 minutes unless `--blocked "<why>"` (every task left needs the user), and plan usage is no reason to stop. At 95% of the 5-hour or weekly limit (read from `~/.cache/ai-quota/claude.json`, which the Claude Code statusline writes) the watcher pauses the run: the supervisor stops the agent and workers at a safe point, writes `reports/<date>-<HHMM>-pause.md` and runs `auto paused <id>`; when the limit resets the watcher wakes everyone and sends `[auto] RESUMED`; time running out while paused closes the run with the pause report (`auto resume <id>` resumes by hand). The hivey agent gets a message (`[auto <agent>] …`) when a run starts, every hour, when it pauses or resumes and when it finishes, each saying what to check, so it watches the run for the user. hivey's idle shutdown (hibernate) is off for the agent's space during a run and restored after.
  `auto say` checks its message reached the agent (a message typed during `/clear` or `/model` used to be lost).
  Every command and event goes, with its time, into the run's action log (`auto log <id>`,
  `~/.hivey/auto/<agent>/runs/<id>.log`), which the supervisor reads to check progress. An agent's wiki that is a
  symlink is hidden from git on start (`.git/info/exclude` + skip-worktree), so git doesn't show it as deleted (undo: `git ls-files -v | grep '^S'` lists them, `git update-index --no-skip-worktree <files>`; needed if a checkout or merge complains about them).
  When the time is up it writes a report (`reports/`), a wiki page and
  `log.md` entry, the agent's Status line and its own `MEMORY.md` (read at the next start), then closes the tab. The
  card shows 🤖 with the time left, the goal, the workers and the task list; ⏹ Stop ends it after the wrap-up.
  Runs: `hivey agent-map auto status`; state in `~/.hivey/agent-map/auto/`.
- **No Jobs tab any more:** the fleet page and the hivey app dropped their Jobs and List tabs; open the jobs pages with
  `hivey agent-map open` (`agent-stats.html`, `agent-map.html` and `agent-logs.html` from `~/.hivey/agent-map/reports/latest`).
- **hivey's layer on the archify pages** (`enhance.py`, after finalize; `agent_map.py enhance [folder]`
  re-applies it): a Stats · Map · Logs navbar on every page; map boxes coloured by spend (green: none →
  red: the most, log scale, with a legend); a hover explanation on each column header; and in each box's
  info card what it does, spend, tokens, calls, models and last run. Boxes are tied to snapshot nodes by
  `map-meta.json` (`{"nodes": {"<box id>": {"refs": [...], "description": "…"}}, "stages": {...}}`,
  written by the nightly model), else by label. A job counts only its own spend, not its agent's.
- **Descriptions** ("what it does"): from a brief's mission, a skill's description or a script's module
  docstring; the scan lists the weak ones in snapshot `descriptions_to_write` (empty, cut off with "…",
  copied from a brief like "You are X" / "Own the…", or shared by two jobs) and the nightly model writes
  a sentence for each (8–18 words, starts with a verb, says what it does and produces) to
  `~/.hivey/agent-map/descriptions.json` (kept, edit freely), which wins over the extracted ones. They
  show in the map's info cards and the run log.
- **Failing boxes:** a box whose job failed (❌), missed its run or logged errors (⚠️) gets ⚠️ after its
  label and a dashed outline; its info card has a "⚠️ Problem" row linking to that job in
  `agent-logs.html#job-<id>` (the logs page opens the row). Data stores are never flagged.
- **Automated vs interactive:** the map, the stats page and map colours count AUTOMATED work only
  (scheduled jobs, scripts, headless `claude -p` / `codex exec`, scripts' API calls; snapshot `usage`).
  People chatting with agents (Claude Code, Codex, Grok in a terminal; snapshot `interactive`, with one
  entry per session) go to **`agent-sessions.html`**: cost by agent and by day, the costliest sessions with
  their peak context (⚠️ over 300k tokens), length and first message, and tips to spend less.
- **Open:** `hivey agent-map open` opens `http://127.0.0.1:42817/latest/agent-map.html`
  (the map first; the stats page when there is no map yet). With no report yet it builds the pages without
  a model in seconds, opens them, then draws the map in the background (`first-run.json` stops a second
  click from starting another build). If a stats page fails, the logs and sessions pages still publish.
- **Refresh:** `hivey agent-map open` serves the pages from 127.0.0.1 (`serve.py`, port 42817 (unregistered, below macOS's temporary ports) or any
  free one, in `~/.hivey/agent-map/server.json`; stops after 2 h unused) so the navbar's ↻ Refresh
  button works: it runs `agent_map.py refresh` (new scan into the latest report's pages, no model, a few
  seconds; the map keeps the night's boxes) and reloads. Only the served pages can trigger it (Origin
  check). Opened as plain files, the button says to open them from the hivey menu.
- **24 hours / 7 days:** every report (nightly and Refresh) also holds the same four pages for the last
  24 hours in `<report>/1d/` (`report.write_day_view`, a second scan with `days=1`); the navbar's
  "24 h | 7 days" toggle opens the same page in the other window. The 24-hour map reuses the night's
  boxes and flows (`day_spec` drops the 7-day dollar amounts and spend card the model wrote) and is
  redrawn with archify; its colours, info cards and legend use the 24-hour numbers.
- **Context window per agent** (`context_window.py`): the Sessions page shows each agent's window for its
  next session, 1M or the standard 200k (Claude Code compacts the session before it grows).
  `hivey agent-map context` lists every agent's window and peak; `hivey agent-map context <agent…> --set
  standard|1M` writes `CLAUDE_CODE_DISABLE_1M_CONTEXT` into that agent's `.claude/settings.json` (old
  file copied to `~/.hivey/old/`). A running session keeps its window until it restarts.
- **Models per job:** the scan reads each job's code for the models it uses, local ones included
  (`nodes[].llm_api.models`: JEV-9B local or Jev on OpenRouter, Claude Opus/Sonnet/Haiku, Grok, DeepSeek,
  Gemini, OpenAI/Codex, Muse, Whisper, Parakeet); the map's info card lists them next to recorded spend.
- **Per day:** the stats page charts the top agents' cost per day and lists each day's cost, tokens and
  top agents (`usage.daily_by_agent` in the snapshot).
- **`agent-logs.html`** (run log, written by code): every scheduled job with ✅ ran ok · ⚠️ errors in
  its log or a missed run (a launchd log older than its schedule allows) · ❌ non-zero exit or not
  loaded · ⏳ running · ❔ no log, its last run, the issue, and on click the error lines and last 40
  log lines; then every agent with 🟢 working · 🔴 blocked · ⚪ idle · ✅ done · ⚫ not running, last
  active, cost, and its newest `logs/` file. Dormant agents fold into one row. When the user asks
  why a job or agent is not working, read its entry in `snapshot.json` (`jobs[].errors`, `tail`,
  `agent_logs`) or open this page, then the full log it names.
- **`nightly`** (`report.py`): scan → stats page written and finalized by code (no LLM) → last night's
  `map.json` copied in → one `claude -p --model sonnet` run (in the report folder, limited tools) that
  confirms new links and updates the map → if the model fails or breaks the map, last night's map is
  rendered unchanged. `reports/latest` moves only when the stats page passed; the 30 newest reports
  are kept. About 2 minutes and $0.03 with Haiku. Log: `nightly.log` and `llm.log` in the report.
- **`schedule install`** writes the LaunchAgent `com.hivey.agent-map` (launchd, not cron: `claude -p`
  needs the login keychain; a run missed during sleep happens on wake). Its log is
  `~/.hivey/agent-map/nightly.log`. Unattended runs need a long-lived Claude login: the user runs
  `claude setup-token`, stores the token in their secret store (`envsave set CLAUDE_CODE_OAUTH_TOKEN`)
  and points the run at it: `hivey agent-map schedule token --command "envsave get es_…"`. Only the
  command is kept (`config.json`); the token is read each night and passed to `claude -p` as
  `CLAUDE_CODE_OAUTH_TOKEN`, never written to a file. Without it, the normal login is used.
- **`schedule offer`** asks once, at the first install (`install.sh`) or the first `hivey update` that
  has it, whether to set the schedule up; the answer is kept in `~/.hivey/agent-map/offer.json`, so it
  is never asked again. Without a person at a terminal it asks nothing.
- When you are the nightly model: follow the prompt you were given, change only `map.json`,
  `agent-map.html` and `links.json` (through `link`), and stop after the map passes.

## Link to a wiki report in local Hivey chat

When linking a wiki page or report in local Hivey chat, run `hivey agent-map wiki-link "<path to the actual wiki .md file>"` after saving it. Use the returned URL unchanged in a descriptive Markdown link. Generate it on this Mac each time. A file link opens the editor and `hivey://report` may be unavailable. If the command fails, give the Hivey navigation path (agent → Details → Wiki → page) and say that the direct link is unavailable. Keep relative links or [[wikilinks]] inside the wiki. Never send local reader URLs to external recipients.

The command resolves the file through vault symlinks, looks up the current desk and checks
that the Wiki reader can read the page. It reuses the running reader or starts it locally
on demand after an idle shutdown. It prints only the URL on success.
The link follows the same vault across desk changes while the local server address stays the same.
For example, from an agent folder run `hivey agent-map wiki-link "./example-wiki/wiki/reports/weekly.md"`.

## Agent fleet (what every agent does now)

`hivey agent-map fleet` (or `fleet`; inside the hivey app: hivey menu → app) opens http://127.0.0.1:42817/fleet/ (old /fleet/ links redirect there; files in `reports/fleet/`; with the hivey desktop app installed it opens the app instead, which shows the fleet; without it, a fleet tab already open in Chrome is reloaded and brought to the front, otherwise it opens in a new Chrome window, not a tab in yours; `HIVEY_FLEET_BROWSER=1` forces Chrome; the desktop pet's click does the same by default): every live
agent in hivey at a desk in a 3D fleet, one room per space, and one spaceship per hivey session (`hivey session list`: the default session flies the classic frigate, the others a carrier, an explorer or a recoloured frigate, their name painted on the hull; a stopped session's ship has cold engines and its agents asleep at their desks, read from its saved `session.json`; a running one's engines burn). Click an agent to open its session in a terminal: the one already showing it, or a new Terminal/iTerm window running `hivey session attach <name>`, which also starts a stopped session. Click the name painted on a ship's hull for its menu (hover shows its agent count): open/start the session, or stop it (a second click confirms; `hivey session stop` ends all its agents and closes its terminal; never the default session). The space outside is one of six scenes (violet, emerald, crimson, deep blue, golden twin suns, a singularity with its lensed accretion disk), chosen with the page's 🌌 setting: a new one on every load, or always the one you pick (saved with the ⏱ setting; `?space=1..6` in the address overrides it). Drag the hull name to move the ship; positions are kept in `~/.hivey/agent-map/fleet-settings.json` with the ⏱ setting. Open, compact and clear reach the agent through its own session's socket. The 3D spaceship view is switched off: the page opens on 🛸 Agents (tabs Agents, Tasks, Board, Dashboards, Self-improve; keys 1–5 in that order). 📋 Tasks is the same 3D room filled with the tasks you started instead of all agents: one wide card per agent you typed a prompt to in the last 1, 3 or 7 days (tabs; your choice is kept in the browser), showing the agent, a short title of the task (first the title the agent wrote itself with `hivey task start "<title>"` in the shared task log `~/.hivey/tasks.jsonl`, fleet.py's `task_log`, kept until the agent runs `hivey task done` and you then ask it something new; a finished task shows "✅ Finished" with its note in the middle; without one, the summary's `task`: Haiku reads your last six prompts to it (`you_prompts`) and the recap and names the subject in 2-6 words, never echoing a reply like "yes" or "queue them"; it is re-written only when you send it a new prompt, passes without the model keep the last title, and until there is one the card shows its current job), its state and the time, needs-you and working first, paused, hibernated and stopped ones included. Click a card: the agent in the middle with the task, "You asked" and your full prompt, its summary and the usual actions (double-click opens it in hivey). Your prompts are fleet.py's `you_at`/`you_said`/`you_first_at`, read from the session log: bus messages from other agents, scheduled checks and compaction summaries don't count (a Slack message from you through the bus does); "automatic runs" adds the agents that only ran on their own. Agents (view id `room`) is a 3D command room (CSS perspective, real DOM): agents are glowing tiles on its two walls (green working, amber needs you, blue done, grey idle, violet closed; the ones needing you nearest the middle), the left wall 💻 Coding for agents whose current task is about code and the right wall 🔬 Research & other for the rest (the summary's `work`, written by Haiku with the task title, else guessed from the task's words: fleet.py `work_of`; a card dragged to the other wall stays there; the agent in the middle has a 🧱 Wall dropdown beside 🤖 Auto Mode, ✨ Auto (by its task), 💻 left or 🔬 right, kept per agent in `fleet-settings.json` `walls`; double-click a wall's title to rename it, kept in `wall_names`, empty for the default), split into ⚡ Running, ⏸ Paused (idle) and 💤 Closed (session stopped). Sessions of the same agent (`ceo`, `ceo · session 2`, …) stay together on one wall as a joined stack: the most urgent on top as a full tile with a ×N badge, the others as small rows under it. A swarm shows only its coordinator's card on the wall, with a 👥N badge (fleet.py `member_desk`: each worker and critic is its own desk with `swarm`, `agent_key` and role `member`, so it is never shown again as an "outside hivey" session). Bring the coordinator to the middle and its agents' cards show under it (name, state, current job; in 📋 Tasks, each one's task), with registered agents that are not running as dim 💤 cards; click one to bring it to the middle, where its coordinator's card shows first. The middle card scrolls with the wheel when the crew makes it taller than the window. The swarm sits in one tab: its running coordinator's, else (coordinator stopped) the liveliest of its agents'. The 3D spaceship view leaves member desks out (their coordinator's `team` draws them). Every card has a ☆ in its bottom-right corner (shown on hover, a gold ★ once starred): it stars the agent (all its sessions, kept in `fleet-settings.json` `favorites`) and a copy of its card shows in a gold ⭐ Favorites row above the walls, in Agents and in Tasks; the copy works like the card, and clicking either star again takes it out of the row. Every agent card (not hivey app chats or sessions outside hivey) has a **+** in its top-right corner: it starts a fresh session of that agent (a new conversation, no resume) in a new tab of its space, in its folder, running the same CLI with the swarm's unattended defaults (Claude, Codex, Grok or agy; server action `new-session`); it then joins the agent's stack as `<agent> · session N`. A stopped session must be opened first. Inside the hivey app the new session opens as its chat (no terminal); in a browser hivey's terminal comes forward on the new pane's tab (`tab focus`: `pane split --focus` alone leaves an attached terminal on whatever tab it showed). A registered agent whose CLI exited (its pane a bare shell, or gone) keeps a 💤 stopped card, with no **+** (fleet.py `stopped_desks`: a swarm counts as live while its coordinator runs (master token, or adopted) or an agent works in its root folder; a coordinator that exited while its workers run on gets this stopped card above them; never by `swarm list`'s gone or the manifest's pane id, which can be stale or another session's); opening it runs `hivey swarm relaunch <swarm> <agent>` on its session (it reuses the shell left in its folder and continues its conversation), then opens its chat. Click a tile and that agent stands on the pedestal in the middle with its summary, jobs and context, the Wall dropdown and 🤖 Auto Mode in one row, and only 💬 Chat, 🖥️ Terminal and ⓘ Details under them (Open, Compact, Clear and the rest are in Details); click it again or the floor and the pedestal is empty. Double-click a tile opens it in hivey; right-click shows details. Drag the room to look around, the wheel moves closer, double-click the floor resets. The agent in the middle: its picture opens its terminal; when it needs you, ✅ Approve (a permission prompt gets Enter, its first option; a question in its reply gets "Yes, go ahead."), ✋ Deny (Esc, or "No, don't do that.") and ✏️ Change (opens the chat); 💬 Chat docks a 3D terminal console at the bottom that shows its terminal live (every 2 s) with a message box (Enter types the message into the agent and presses Enter). With 🔊 Voice on, an agent brought to the middle says what it is doing and wants, without its name (its summary, spoken by the local Kokoro voice through `tts`; MP3s cached in `~/.hivey/agent-map/voice/`), and the ship notes in this paragraph describe code that stays but no tab shows. Board cards: working agents glow green, agents that need you (blocked or asking) glow amber; an agent that coordinates or works in a hivey-job-creator job shows a green progress bar per job (tasks merged of total) and a 📊 Board button that starts the job board if needed and opens its animated task graph. The details panel (right-click an agent, or ⓘ; ⓘ again closes it) has a 📚 Wiki section: the agent's own `<name>-wiki/` (in its folder, or the folder named after its space under `~/agents` or `~/swarms`), its 8 newest pages and reports (research reports under `raw/` count too: a `merged.md` or a file named `*report*`, never the drafts next to it) and its latest `log.md` entries; click one and it opens right there in the panel, rendered (server action `wiki-read`, serve.py `read_wiki_page`: only .md files inside that wiki; Obsidian callouts, tables, task boxes, [[wikilinks]] and links to other pages open in the reader too, ← Back walks back, ↗ Obsidian opens the page in Obsidian), so in the hivey app you never leave its window. The panel has a ✕ Close bar on top (Esc too) and no Open, Compact or Clear (they are on the agent's chat and card; only 🧽 Clean CLAUDE.md and the app's 🗑 Delete stay): in the hivey app it hides the Details beside the chat (a `close-details` message to the app) or closes the Details window (the page goes to `/hv-close-details`, which the app's window closes on). After a /compact the context shown is the compacted size until the agent's next reply. A Claude agent whose `CLAUDE.md` is over Claude Code's 40k-character limit (counted like Claude Code: UTF-16 length) gets a red **⚠ CLAUDE.md** badge, a header pill to filter them, and a **🧽 Clean CLAUDE.md** button (two clicks): the server runs `hivey claude-md clean <pane>` in the background (log `~/.hivey/agent-map/claude-md-<pane>.log`): Opus rewrites the file to about 30k, the original goes to `~/.hivey/old/claude-md/`, and once the agent is idle it exits and resumes its conversation in its pane (`hivey hibernate restart`). Solo agents, extra sessions in a space and
each swarm's coordinator get a desk; a swarm's workers and critics stand beside their coordinator's desk.

- **Reads** each desk's terminal (`hivey pane read`, any CLI) and its Claude Code session log (context
  size = input + cache tokens of the last reply, model, last prompt, the session recap, last replies and
  tools). `fleet.py run` writes `~/.hivey/agent-map/reports/fleet/fleet.json`.
- **Summarizes** with Haiku (`claude -p --model haiku`, no tools, no settings, no session saved), in
  batches of 10, only the desks whose terminal or log changed (`~/.hivey/agent-map/fleet-cache.json`):
  current job, a speech-bubble line, up to 3 achievements, next step, what to answer when it waits
  for you, and keep / compact / clear advice. `--no-llm` (or a failed call) falls back to the recap.
- **Refreshes** while the page is open (the server's fleet clock; the page polls every 5 s): a pass
  without the model every 10 seconds (`run --quick --no-llm`: status, context, terminals and the task log
  are fresh, no tokens, each desk keeps its last summary). The model (Haiku) only runs when the page is
  opened or reloaded and on ⟳ / `r`: a full pass that rewrites the page in about a second and then adds
  the new summaries of the desks whose terminal changed. The page's ⏱ setting picks every 10 seconds
  (that; stored as `minute`), every 5 min, 15 min or hour (the same passes, less often) or on reload only (no clock),
  saved in `~/.hivey/agent-map/fleet-settings.json`. The header shows the time of the last update, of
  the last full summary pass and of the next update.
- **Page** (titled "hivey fleet", with the hivey logo; the ⚙ button holds the 🎵 music, ⏱ updates and 🌌 background settings): Fleet (Three.js r160, MIT, vendored in `scripts/fleet/` with RoomEnvironment, OutlineEffect and the bloom
  post-processing; `ship.js` builds the scene: the deck of a spacecraft floating in front of a galaxy, viewports, hull
  light strips, an observation lounge with a holotable, galley, server racks, plant pods; the crew are mini robots,
  one per desk, glass visor eyes in the status colour, team-coloured ear pods; ✨ HD (bloom) or 🎨 comic, `t`; only working agents move, a blocked one waves, labels
  give way by urgency so hundreds stay readable), Board (cards by what needs you), List (sortable rows).
  No strip of blocked agents over the page (the agent cards already show who needs you). Click an agent: `hivey agent focus` plus
  the exact Terminal/iTerm tab running hivey comes forward. Right-click or ⓘ: details (context gauge,
  terminal tail). Compact / Clear type `/compact` or `/clear` into an agent that is not working (two
  clicks).

- **Models and music** (`scripts/fleet/models/`, `music/`, stored as `.b64` because skills install text files;
  `fleet.py` decodes them into the page folder): the animated crew robot (RobotExpressive, Tomás Laulhé /
  Quaternius, CC0: Idle + nods when working, Wave when blocked, ThumbsUp when done, Sitting when idle), Kenney
  Space Kit and Space Station Kit pieces (CC0: desks, chairs, generators, dishes, small craft, astronauts,
  consoles, crates), licences in `models/LICENSE-*`; 10 MusicGen electronic space tracks (`music/README.txt` has their prompts), 🔇/🎵 or `m`; the 🎵 menu plays a new one each time (moving on when one ends) or always one (saved with the other settings). Browsers allow sound only after you touch the page, so when playing at once is refused the music starts with your first click or key press anywhere.
- **🖥 Dashboards tab** (key 5): the dashboards the user's agents keep, listed on the left; the one you pick loads
  in a frame on the right (⟳, Open in tab ↗, Edit, Remove), with a live up/down dot per dashboard (`GET
  /hv-dashboard-status`, checked from this Mac). The list is in `fleet-settings.json` under `dashboards`
  (owner-only file); **+ Add** on the page or `hivey agent-map dashboard add|list|edit|remove …` (`scripts/dashboards.py`,
  the `hivey-dashboards` skill) edit the same list. A dashboard can carry a login token: `default` (the user's
  default dashboard token, `dashboard_token` in the settings file, an EnvSave key that opens all their dashboards),
  its own EnvSave `es_…` key, or a value. The frame opens `GET /hv-dashboard-open?id=…`, which redirects to its URL
  with the token added as a query parameter (`token_param`, default `token`), so the page never holds tokens; the
  dashboard trades it for its own session cookie (token login: hivey-dashboards skill, `references/token-login.md`).
  A site that sends you to another site first (a hosting login wall) or forbids framing shows why and an Open in
  tab button. Each dashboard's `open` is `""` (inside the page) or `"tab"` (clicking it in the list opens a new
  browser tab, no frame; form Open → in a new tab, or `--open tab|page`); new claude.ai links default to a tab.
- **CEO**: the space named `ceo` gets the captain's bridge, its own room in the ship's nose (gold trim, main
  viewscreen); its master sits at the captain's console.

## Spend log (`hivey_spend.py`)

Calls made through Claude Code, Codex and Grok CLI are already counted from their own transcripts, and
claude-api-guard logs the Anthropic API calls that go through it. Everything else (scripts calling
OpenAI, OpenRouter/DeepSeek, xAI/Grok, Gemini, Anthropic without the guard, a local server) logs one
line per call to `~/.hivey/spend/ledger.jsonl` with the core function:

```python
import os, sys; sys.path.insert(0, os.path.expanduser("~/.claude/skills/hivey-agent-map/scripts"))
import hivey_spend
resp = client.chat.completions.create(...)      # an SDK object, a dict, or a requests/httpx response
hivey_spend.record(resp, agent="x-ai-agents-trends")
```

It reads the usage block of Anthropic Messages, OpenAI Chat Completions and Responses (also
OpenRouter, xAI, DeepSeek and other compatible APIs, with their reported `cost` when present) and
Gemini `usageMetadata`, estimates the cost when none is reported, and never raises. Other entry
points: `hivey_spend.record_usage(agent=, provider=, model=, input=, output=, cache_read=, cache_write=,
cost_usd=)`, a shell pipe that echoes the response unchanged
(`curl … | python3 $M/hivey_spend.py --agent my-job`), and
`python3 -I $M/agent_map.py log --agent N --provider P --model M --in N --out N [--cost USD]`.
`agent` defaults to `$HIVEY_AGENT`, else the agent of the current folder. For a streamed call, pass
the final message (or the last chunk carrying usage).

## Costs and limits

- Costs are list-price estimates (`hivey_spend.PRICES`; override in `~/.hivey/agent-map/prices.json`
  as `{"model-substring": [in, out, cache_read, cache_write]}` per million tokens). Claude Code on a
  Max plan and Codex on Plus are not billed per token: call their cost "API-equivalent". Grok CLI and
  OpenRouter report real cost, used as is.
- Antigravity (`agy`) keeps no token data on disk: it shows as running, not as spend (the stats page notes it only when a job or hivey agent runs agy).
- Codex sessions are zstd-compressed; without `zstd` on PATH they are skipped.
- Read-only: the scan never edits jobs, plists or scripts.
