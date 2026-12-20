//! superapp backend: a small, fixed set of commands that run `claude`, `hivey` and the ChatGPT
//! driver for the web UI. The UI never gets a shell: every command builds its own argv and
//! validates what it passes through.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

mod transcript;

/// System prompt appended to every Claude chat so answers use what this UI can draw.
const RICH_PROMPT: &str = "You are answering inside the hivey desktop app, a UI that renders rich output. \
Structure answers so they scan well: open with a one-line bolded takeaway, then use ## section headings and \
### subheadings, short paragraphs, bullet lists, **bold** key terms, and GitHub callouts \
(> [!TIP], > [!NOTE], > [!IMPORTANT], > [!WARNING], > [!CAUTION]) for advice, caveats and risks. \
Use GitHub-flavored Markdown tables for comparisons and numbers. \
Prefer visuals whenever they make things clearer. Diagrams, best first: \
(1) for architecture, workflows, sequences, data flows, timelines or ERDs worth keeping, use the archify skill \
when it is available and then write the absolute path of the .html file it produced on its own line: the UI embeds it live; \
(2) for quick diagrams, ```mermaid fenced blocks (flowchart, sequence, timeline, mindmap, quadrantChart, gantt, pie); \
(3) for whiteboard sketches, an ```excalidraw fenced block holding a JSON array of skeleton elements \
(rectangle/ellipse/diamond with id, x, y, width, height, backgroundColor and label {text}; \
arrow with x, y, start {id}, end {id} and optional label {text}), or the path of a .excalidraw file. \
For a custom visual (Venn diagram, concept map, layered stack, cycle, comparison, annotated illustration), \
draw it yourself as a ```svg fenced block, the way ChatGPT does: one <svg> with a viewBox (about 900 wide) and \
width=\"100%\", a <title>, no scripts or external links; dark background #101318 or transparent; shapes with \
translucent fills (fill-opacity 0.12 to 0.25) and 2 to 3 px strokes in #6aa9ff, #43c47a, #b48cff, #f5b83d, #ff6b6b; \
large bold labels (font-size 40 to 64 for names, 22 to 28 for captions) in #f3f5f9, font-family -apple-system, \
Inter, sans-serif, text-anchor middle; generous spacing and no clutter. \
Charts: ```vega-lite fenced JSON specs with inline data (data.values), no remote data. \
Math: LaTeX with $...$ or $$...$$. Images, videos (mp4, webm, mov), audio (mp3, wav, m4a), PDFs and local HTML pages: \
write their absolute local path or https URL on its own line: the UI embeds a viewer or player. \
When you create a media, image or HTML file, always mention its absolute path.";

/// Reads the HTML of ChatGPT's last answer over the app's debug port (read-only).
const CG_HTML_JS: &str = include_str!("../../scripts/cg-html.mjs");

/// PATH from the user's login shell: a Finder-launched app only gets /usr/bin:/bin.
fn shell_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let out = std::process::Command::new("/bin/zsh")
            .args(["-ilc", "printf '%s' \"$PATH\""])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        let mut path = match out {
            Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
            _ => String::new(),
        };
        // The interactive shell may print noise before PATH; keep the last line.
        if let Some(last) = path.lines().last() {
            path = last.to_string();
        }
        let home = home_dir();
        let extra = [
            format!("{}/.local/bin", home.display()),
            format!("{}/.bun/bin", home.display()),
            "/opt/homebrew/bin".to_string(),
            "/usr/local/bin".to_string(),
            "/usr/bin".to_string(),
            "/bin".to_string(),
        ];
        for e in extra {
            if !path.split(':').any(|p| p == e) {
                if !path.is_empty() {
                    path.push(':');
                }
                path.push_str(&e);
            }
        }
        path
    })
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

fn cmd(program: &str) -> Command {
    let mut c = Command::new(program);
    c.env("PATH", shell_path())
        // If the app was started from inside a Claude Code pane, don't make claude think it is nested.
        .env_remove("CLAUDECODE")
        // Nor from a hivey pane: an inherited pane id makes `hivey msg send` sign the app's
        // messages as whichever agent owns (or once owned) that pane.
        .env_remove("HERDR_PANE_ID")
        .env_remove("HERDR_ACTIVE_PANE_ID")
        .kill_on_drop(true);
    c
}

#[derive(Serialize)]
struct Output {
    code: i32,
    stdout: String,
    stderr: String,
}

async fn run_cmd(mut c: Command, timeout: Duration) -> Result<Output, String> {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let child = c.spawn().map_err(|e| format!("could not start: {e}"))?;
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(o)) => Ok(Output {
            code: o.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
        }),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err(format!("timed out after {}s", timeout.as_secs())),
    }
}

/// Running Claude turns by chat id, so the UI can stop one.
#[derive(Default)]
struct Running(Mutex<HashMap<String, u32>>);

#[derive(Clone, Serialize)]
struct ClaudeLine {
    chat_id: String,
    line: String,
}

#[derive(Clone, Serialize)]
struct ClaudeExit {
    chat_id: String,
    code: i32,
    stderr: String,
}

fn valid_model(m: &str) -> bool {
    !m.is_empty()
        && m.len() <= 80
        && m.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:[]/".contains(c))
}

fn valid_session(s: &str) -> bool {
    s.len() <= 64 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

#[tauri::command]
fn home() -> String {
    home_dir().display().to_string()
}

/// Starts one Claude Code turn (`claude -p`, stream-json) and streams its lines as
/// `claude-line` events, then a `claude-exit` event.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // mirrors the UI's chat settings one to one
async fn claude_send(
    app: AppHandle,
    running: State<'_, Running>,
    chat_id: String,
    prompt: String,
    session_id: Option<String>,
    cwd: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    rich: bool,
) -> Result<(), String> {
    let mut c = cmd("claude");
    c.args([
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Like a hivey agent (swarm/adapter.rs: --chrome --dangerously-skip-permissions --model opus).
        "--chrome",
    ]);
    if let Some(s) = session_id.filter(|s| !s.is_empty()) {
        if !valid_session(&s) {
            return Err("bad session id".into());
        }
        c.args(["--resume", &s]);
    }
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        if !valid_model(&m) {
            return Err("bad model name".into());
        }
        c.args(["--model", &m]);
    }
    if let Some(p) = permission_mode.filter(|p| !p.is_empty()) {
        if !["default", "acceptEdits", "plan", "bypassPermissions"].contains(&p.as_str()) {
            return Err("bad permission mode".into());
        }
        c.args(["--permission-mode", &p]);
    }
    if rich {
        c.args(["--append-system-prompt", RICH_PROMPT]);
    }
    let dir = match cwd.filter(|d| !d.trim().is_empty()) {
        Some(d) => PathBuf::from(expand_tilde(&d)),
        None => home_dir(),
    };
    if !dir.is_dir() {
        return Err(format!("folder not found: {}", dir.display()));
    }
    c.current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = c.spawn().map_err(|e| format!("could not start claude: {e}"))?;
    if let Some(pid) = child.id() {
        if let Ok(mut r) = running.0.lock() {
            r.insert(chat_id.clone(), pid);
        }
    }
    // The prompt goes in on stdin so nothing in it is parsed as a flag.
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt.as_bytes()).await.map_err(|e| e.to_string())?;
        drop(stdin);
    }
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut stderr = child.stderr.take().ok_or("no stderr")?;

    let app2 = app.clone();
    let id2 = chat_id.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Err(e) = app2.emit("claude-line", ClaudeLine { chat_id: id2.clone(), line }) {
                tracing::warn!("emit failed: {e}");
            }
        }
        let mut err = String::new();
        let _ = stderr.read_to_string(&mut err).await;
        let code = match child.wait().await {
            Ok(s) => s.code().unwrap_or(-1),
            Err(_) => -1,
        };
        let tail: String = err.chars().rev().take(4000).collect::<Vec<_>>().into_iter().rev().collect();
        let _ = app2.emit("claude-exit", ClaudeExit { chat_id: id2, code, stderr: tail });
    });
    Ok(())
}

#[tauri::command]
fn claude_stop(running: State<'_, Running>, chat_id: String) -> Result<(), String> {
    let pid = running.0.lock().map_err(|e| e.to_string())?.remove(&chat_id);
    if let Some(pid) = pid {
        // SIGINT lets claude save the session before exiting.
        let _ = std::process::Command::new("kill").args(["-INT", &pid.to_string()]).status();
    }
    Ok(())
}

fn expand_tilde(p: &str) -> String {
    if p == "~" {
        return home_dir().display().to_string();
    }
    if let Some(rest) = p.strip_prefix("~/") {
        return home_dir().join(rest).display().to_string();
    }
    p.to_string()
}

/// `hivey [--session <name>]`: the default hivey session, or a named one (`hivey session list`).
fn hivey_in(session: &Option<String>) -> Result<Command, String> {
    let mut c = cmd("hivey");
    match session.as_deref().filter(|s| !s.is_empty() && *s != "default") {
        Some(s) if valid_slug(s) => {
            c.args(["--session", s]);
        }
        Some(_) => return Err("bad hivey session name".into()),
        None => {}
    }
    Ok(c)
}

/// `hivey swarm list --json` (of a named hivey session when given).
#[tauri::command]
async fn hivey_agents(session: Option<String>) -> Result<Value, String> {
    let mut c = hivey_in(&session)?;
    c.args(["swarm", "list", "--json"]);
    let o = run_cmd(c, Duration::from_secs(20)).await?;
    if o.code != 0 {
        return Err(format!("hivey swarm list failed: {}", o.stderr.trim()));
    }
    serde_json::from_str(&o.stdout).map_err(|e| format!("bad JSON from hivey: {e}"))
}

fn valid_slug(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Sends a message to an agent through the hivey bus (`hivey msg send <swarm>/<agent>`).
#[tauri::command]
async fn hivey_send(swarm: String, agent: String, text: String, urgent: bool, session: Option<String>) -> Result<String, String> {
    if !valid_slug(&swarm) || !valid_slug(&agent) {
        return Err("bad agent name".into());
    }
    if text.trim().is_empty() {
        return Err("empty message".into());
    }
    let mut c = hivey_in(&session)?;
    // Everything typed in the app is the user's own words: never let hivey guess the sender.
    c.args(["msg", "send", &format!("{swarm}/{agent}"), "--from", "human"]);
    if urgent {
        c.arg("--urgent");
    }
    c.arg("--").arg(&text);
    let o = run_cmd(c, Duration::from_secs(20)).await?;
    if o.code != 0 {
        return Err(format!("{}{}", o.stderr.trim(), o.stdout.trim()));
    }
    Ok(o.stdout.trim().to_string())
}

/// New lines of an agent's Claude Code session log (its newest `*.jsonl`).
#[tauri::command]
fn agent_transcript(root: String, session: Option<String>, file: Option<String>, offset: u64) -> Result<transcript::Chunk, String> {
    // The fleet shows folders as ~/…; Claude Code names its log folder after the full path.
    let root = match root.strip_prefix("~/") {
        Some(rest) => home_dir().join(rest).to_string_lossy().into_owned(),
        None => root,
    };
    let dir = home_dir().join(".claude").join("projects").join(transcript::project_dir_name(&root));
    // A session id is a uuid; anything else falls back to the folder's newest log.
    let session = session.filter(|s| !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
    let mut chunk = transcript::read_new(&dir, session.as_deref(), file.as_deref(), offset, 600)?;
    // Sent on every poll, whatever the offset: it comes and goes without the log changing.
    chunk.pending = chunk.file.as_deref().and_then(|f| transcript::pending_question(&home_dir().join(".hivey").join("questions"), f));
    Ok(chunk)
}

/// Every pane hivey runs (`hivey pane list`): one per agent chat, including side chats that
/// aren't registered swarm agents, each with its Claude session id when known.
#[tauri::command]
async fn hivey_panes(session: Option<String>) -> Result<Value, String> {
    let mut c = hivey_in(&session)?;
    c.args(["pane", "list"]);
    let o = run_cmd(c, Duration::from_secs(20)).await?;
    if o.code != 0 {
        return Err(format!("hivey pane list failed: {}", o.stderr.trim()));
    }
    let v: Value = serde_json::from_str(&o.stdout).map_err(|e| format!("bad JSON from hivey: {e}"))?;
    Ok(v.pointer("/result/panes").cloned().unwrap_or(Value::Array(vec![])))
}

/// Types a message into a pane and presses Enter (`hivey pane run`), for side chats that the
/// hivey bus can't address. Claude Code queues it if the chat is busy.
#[tauri::command]
async fn pane_send(pane_id: String, text: String, session: Option<String>) -> Result<(), String> {
    if pane_id.is_empty() || pane_id.len() > 32 || !pane_id.chars().all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '_' || c == '-') {
        return Err("bad pane id".into());
    }
    if text.trim().is_empty() {
        return Err("empty message".into());
    }
    let mut c = hivey_in(&session)?;
    c.args(["pane", "run", &pane_id, &text]);
    let o = run_cmd(c, Duration::from_secs(20)).await?;
    if o.code != 0 {
        return Err(format!("hivey pane run failed: {}", o.stderr.trim()));
    }
    Ok(())
}

/// Presses keys in a pane (`hivey pane send-keys`), then types `text` (`send-text`) and presses
/// `after`: answers a question an agent asks in its terminal (AskUserQuestion) from the chat.
#[tauri::command]
async fn pane_keys(pane_id: String, keys: Vec<String>, text: Option<String>, after: Vec<String>, session: Option<String>) -> Result<(), String> {
    if pane_id.is_empty() || pane_id.len() > 32 || !pane_id.chars().all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '_' || c == '-') {
        return Err("bad pane id".into());
    }
    const KEYS: &[&str] = &["up", "down", "enter", "tab", "esc"];
    if keys.iter().chain(&after).any(|k| !KEYS.contains(&k.as_str())) || keys.len() + after.len() > 200 {
        return Err("bad keys".into());
    }
    let send = |args: Vec<&str>| {
        let session = session.clone();
        let args: Vec<String> = args.into_iter().map(str::to_string).collect();
        async move {
            let mut c = hivey_in(&session)?;
            c.args(&args);
            let o = run_cmd(c, Duration::from_secs(20)).await?;
            if o.code != 0 {
                return Err(format!("hivey {} failed: {}", args[1], o.stderr.trim()));
            }
            Ok::<(), String>(())
        }
    };
    if !keys.is_empty() {
        let mut a = vec!["pane", "send-keys", pane_id.as_str()];
        a.extend(keys.iter().map(String::as_str));
        send(a).await?;
    }
    if let Some(t) = text.as_deref().filter(|t| !t.is_empty()) {
        send(vec!["pane", "send-text", pane_id.as_str(), t]).await?;
    }
    if !after.is_empty() {
        let mut a = vec!["pane", "send-keys", pane_id.as_str()];
        a.extend(after.iter().map(String::as_str));
        send(a).await?;
    }
    Ok(())
}

fn chatgpt_script() -> PathBuf {
    home_dir().join(".claude/skills/chatgpt/scripts/chatgpt.mjs")
}

#[derive(Serialize)]
struct ChatGptReply {
    code: i32,
    text: String,
    html: Option<String>,
    stderr: String,
}

/// Sends a prompt through the chatgpt skill's driver (which holds the shared app lock), then
/// reads the answer's HTML so tables, code and images survive.
#[tauri::command]
async fn chatgpt_send(chat_id: String, text: String, new_chat: bool, model: Option<String>, effort: Option<String>) -> Result<ChatGptReply, String> {
    let script = chatgpt_script();
    if !script.exists() {
        return Err(format!("ChatGPT driver not found at {}", script.display()));
    }
    if !valid_chat_id(&chat_id) {
        return Err("invalid chat id".into());
    }
    if text.trim().is_empty() {
        return Err("empty prompt".into());
    }
    // A file avoids argv length limits and flag parsing of the prompt; one per chat so
    // chats waiting in line for the app don't overwrite each other's prompts.
    let tmp = std::env::temp_dir().join(format!("superapp-chatgpt-{chat_id}.md"));
    std::fs::write(&tmp, &text).map_err(|e| e.to_string())?;
    let mut c = cg_cmd(&chat_id);
    c.arg(&script).arg(if new_chat { "ask" } else { "send" });
    if new_chat {
        c.args(["--mode", "chat"]);
        if let Some(m) = model.filter(|m| !m.is_empty()) {
            c.args(["--model", &m]);
        }
        if let Some(e) = effort.filter(|e| !e.is_empty()) {
            c.args(["--effort", &e]);
        }
    }
    c.arg("--file").arg(&tmp);
    let mut o = run_cmd(c, Duration::from_secs(5400)).await?;
    // Exit 3: still running (long answers); keep waiting.
    let mut waits = 0;
    while o.code == 3 && waits < 4 {
        let mut w = cg_cmd(&chat_id);
        w.arg(&script).arg("wait");
        o = run_cmd(w, Duration::from_secs(1000)).await?;
        waits += 1;
    }
    let _ = std::fs::remove_file(&tmp);
    // Still holding this chat's lock, so the app shows this chat's answer.
    let html = chatgpt_html().await.ok().flatten();
    Ok(ChatGptReply { code: o.code, text: o.stdout.trim().to_string(), html, stderr: o.stderr.trim().to_string() })
}

fn valid_chat_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
}

/// The chatgpt driver keyed to one superapp chat: the skill's app lock remembers each owner's
/// conversation and reopens it before sending, and owners queue for the single ChatGPT app.
fn cg_cmd(chat_id: &str) -> Command {
    let mut c = cmd("node");
    c.env("CHATGPT_LOCK_OWNER", format!("superapp-{chat_id}"))
        // The lock stays valid while superapp runs, not just while one node command runs.
        .env("CHATGPT_LOCK_PID", std::process::id().to_string());
    c
}

async fn chatgpt_html() -> Result<Option<String>, String> {
    let mut c = cmd("node");
    c.args(["--input-type=module", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(CG_HTML_JS.as_bytes()).await.map_err(|e| e.to_string())?;
    }
    let o = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .map_err(|_| "timeout".to_string())?
        .map_err(|e| e.to_string())?;
    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
    Ok(if o.status.success() && !s.is_empty() { Some(s) } else { None })
}

/// Copies this chat's latest answer again (after a reader fix, or when the first copy came out wrong).
/// The driver's `read` reopens this chat's conversation under the app lock; the caller releases.
#[tauri::command]
async fn chatgpt_reread(chat_id: String) -> Result<ChatGptReply, String> {
    if !valid_chat_id(&chat_id) {
        return Err("invalid chat id".into());
    }
    let mut c = cg_cmd(&chat_id);
    c.arg(chatgpt_script()).arg("read");
    let o = run_cmd(c, Duration::from_secs(600)).await?;
    let html = if o.code == 0 { chatgpt_html().await.ok().flatten() } else { None };
    Ok(ChatGptReply { code: o.code, text: o.stdout.trim().to_string(), html, stderr: o.stderr.trim().to_string() })
}

/// Gives the ChatGPT app back to other jobs (the driver's `release`).
#[tauri::command]
async fn chatgpt_release(chat_id: String) -> Result<(), String> {
    if !valid_chat_id(&chat_id) {
        return Err("invalid chat id".into());
    }
    let mut c = cg_cmd(&chat_id);
    c.arg(chatgpt_script()).arg("release");
    run_cmd(c, Duration::from_secs(30)).await.map(|_| ())
}

#[tauri::command]
async fn chatgpt_status() -> Result<Output, String> {
    let mut c = cmd("node");
    c.arg(chatgpt_script()).arg("status");
    run_cmd(c, Duration::from_secs(30)).await
}

/// Opens an http(s) link or an existing local file in the default macOS app.
#[tauri::command]
fn open_external(target: String) -> Result<(), String> {
    let t = expand_tilde(&target);
    let ok = t.starts_with("https://") || t.starts_with("http://") || (t.starts_with('/') && Path::new(&t).exists());
    if !ok {
        return Err("only http(s) links and existing files can be opened".into());
    }
    std::process::Command::new("open").arg(&t).status().map_err(|e| e.to_string())?;
    Ok(())
}

/// The hivey fleet page (Agents, Tasks, Board, List, Jobs, Dashboards, Self-improve), served by the
/// hivey-agent-map skill on 127.0.0.1. Its own `serve.ensure()` reuses the running server or starts one.
#[tauri::command]
async fn fleet_url() -> Result<String, String> {
    let scripts = home_dir().join(".claude/skills/hivey-agent-map/scripts");
    if !scripts.join("serve.py").is_file() {
        return Err("the hivey-agent-map skill is not installed (~/.claude/skills/hivey-agent-map)".into());
    }
    let mut c = cmd("python3");
    c.args(["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import serve; print(serve.ensure() or '')"])
        .arg(&scripts);
    let o = run_cmd(c, Duration::from_secs(30)).await?;
    let port: u16 = o.stdout.trim().parse().map_err(|_| format!("the fleet page server did not start: {}", o.stderr.trim()))?;
    Ok(format!("http://127.0.0.1:{port}/fleet/"))
}

/// Reads the fleet settings, or changes some first: `patch` holds any of every, track, space, room_theme,
/// term_mode and term_profile (the fleet page's ⚙ settings, which the app shows in its own Settings). Goes through the
/// fleet server, which checks each value, keeps the file and repaints the open hivey terminal windows.
#[tauri::command]
async fn fleet_settings(patch: Option<Value>) -> Result<Value, String> {
    let base = fleet_url().await?;
    let origin = base.trim_end_matches("/fleet/").to_string();
    let mut body = serde_json::Map::new();
    // Plain text only (the server checks each value against what it knows: modes, profiles, agents).
    let plain = |s: &str| !s.is_empty() && s.len() <= 200 && !s.chars().any(|c| c.is_control());
    if let Some(Value::Object(m)) = patch {
        for (k, v) in m {
            let ok = match k.as_str() {
                "every" | "track" | "space" | "room_theme" | "term_mode" | "term_open_mode" | "details_mode" => v.as_str().is_some_and(plain),
                // one agent's own way to open its terminal ("" clears it)
                "term_open" => v["agent"].as_str().is_some_and(plain) && v["how"].as_str().is_some(),
                // one agent's own Terminal profile ("" clears it)
                // a background you add: its name, file type and the file (base64, up to 25 MB)
                "add_background" => v["name"].as_str().is_some_and(plain) && v["ext"].as_str().is_some_and(plain)
                    && v["data"].as_str().is_some_and(|d| !d.is_empty() && d.len() <= 36 * 1024 * 1024),
                "remove_background" => v.as_str().is_some_and(plain),
                // the ⭐ Favorites bar's ★: the starred names left after one is unstarred
                "favorites" => v.as_array().is_some_and(|a| a.len() <= 100 && a.iter().all(|x| x.as_str().is_some_and(plain))),
                "term_profile" => v["agent"].as_str().is_some_and(plain) && v["profile"].as_str().is_some_and(|p| p.is_empty() || plain(p)),
                _ => false,
            };
            if !ok {
                return Err(format!("bad setting {k}"));
            }
            body.insert(k, v);
        }
    }
    // The body goes through a temp file: an added background is far too big for a command line.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("hivey-settings-{}-{n}.json", std::process::id()));
    std::fs::write(&tmp, Value::Object(body).to_string()).map_err(|e| format!("could not write the request: {e}"))?;
    let mut c = cmd("curl");
    c.args(["-s", "-m", "60", "-X", "POST", "-H", "Content-Type: application/json", "-H"])
        .arg(format!("Origin: {origin}"))
        .arg("--data-binary")
        .arg(format!("@{}", tmp.display()))
        .arg(format!("{origin}/hv-fleet-settings"));
    let o = run_cmd(c, Duration::from_secs(70)).await;
    let _ = std::fs::remove_file(&tmp);
    let o = o?;
    serde_json::from_str(&o.stdout).map_err(|_| format!("the fleet server answered: {}", o.stdout.chars().take(200).collect::<String>()))
}

/// 🖥️ on an agent's chat: the fleet server opens its terminal, like 🖥️ Terminal on its fleet card (only
/// this agent in a new window, or hivey on it, as Settings → Agent terminals says; for a session
/// outside hivey, its terminal tab comes to the front). `id` is the fleet desk id.
#[tauri::command]
async fn agent_terminal(id: String) -> Result<String, String> {
    let v = fleet_action(&id, "terminal").await?;
    let msg = v["message"].as_str().unwrap_or("").to_string();
    if v["ok"].as_bool() == Some(true) { Ok(msg) } else { Err(if msg.is_empty() { "could not open its terminal".into() } else { msg }) }
}

// hivey: ⇢ Move into hivey on a chat outside hivey: the fleet server ends it in its terminal tab and
// resumes it in a new workspace of the current hivey session. Returns the new pane id.
#[tauri::command]
async fn adopt_outside(id: String) -> Result<String, String> {
    if !id.starts_with("outside/") {
        return Err("only a chat outside hivey can be moved".into());
    }
    let v = fleet_action(&id, "adopt").await?;
    let pane = v["message"]["pane"].as_str().unwrap_or("").to_string();
    if v["ok"].as_bool() == Some(true) && !pane.is_empty() {
        return Ok(pane);
    }
    let msg = v["message"].as_str().unwrap_or("could not move it into hivey");
    Err(msg.to_string())
}

/// POST {id, action} to the fleet server's /hv-fleet-action; its JSON answer ({ok, message}).
async fn fleet_action(id: &str, action: &str) -> Result<Value, String> {
    let ok_id = !id.is_empty() && id.len() <= 160 && !id.chars().any(|c| c.is_control() || c == '"' || c == '\\');
    if !ok_id {
        return Err("bad agent id".into());
    }
    let base = fleet_url().await?;
    let origin = base.trim_end_matches("/fleet/").to_string();
    let body = serde_json::json!({ "id": id, "action": action }).to_string();
    let mut c = cmd("curl");
    c.args(["-s", "-m", "30", "-X", "POST", "-H", "Content-Type: application/json", "-H"])
        .arg(format!("Origin: {origin}"))
        .arg("--data-binary")
        .arg(body)
        .arg(format!("{origin}/hv-fleet-action"));
    let o = run_cmd(c, Duration::from_secs(40)).await?;
    serde_json::from_str(&o.stdout).map_err(|_| format!("the fleet server answered: {}", o.stdout.chars().take(200).collect::<String>()))
}

/// The desktop pets and the one in use (`hivey pet list --json`).
#[tauri::command]
async fn pet_list() -> Result<Value, String> {
    let mut c = cmd("hivey");
    c.args(["pet", "list", "--json"]);
    let o = run_cmd(c, Duration::from_secs(20)).await?;
    serde_json::from_str(&o.stdout).map_err(|_| format!("hivey pet list: {}", o.stderr.trim().chars().take(200).collect::<String>()))
}

/// Switches to a pet (`hivey pet use <id>`, built the first time: about a minute) or turns it off (no id).
#[tauri::command]
async fn pet_use(id: Option<String>) -> Result<String, String> {
    let mut c = cmd("hivey");
    match id.filter(|i| !i.is_empty()) {
        Some(i) if i.len() <= 40 && i.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-') => {
            c.args(["pet", "use", &i]);
        }
        Some(_) => return Err("bad pet id".into()),
        None => {
            c.args(["pet", "off"]);
        }
    }
    let o = run_cmd(c, Duration::from_secs(300)).await?;
    if o.code != 0 {
        return Err(format!("{}{}", o.stdout, o.stderr).trim().chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect());
    }
    Ok(o.stdout.trim().lines().last().unwrap_or("done").to_string())
}

/// Publishes superapp's chats to ~/.hivey/superapp/desks.json for the hivey fleet page, which shows them
/// as agents and tasks next to hivey's. Written whole and atomically (temp file + rename).
#[tauri::command]
fn publish_desks(desks: Value) -> Result<(), String> {
    let Value::Array(list) = desks else {
        return Err("desks must be a list".into());
    };
    let dir = home_dir().join(".hivey/superapp");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let body = serde_json::json!({ "pid": std::process::id(), "desks": list });
    let text = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    if text.len() > 2_000_000 {
        return Err("desks too large".into());
    }
    let tmp = dir.join("desks.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("desks.json")).map_err(|e| e.to_string())
}

/// Folder of the sample files the Showcase chat embeds (bundled as app resources).
#[tauri::command]
fn demo_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?.join("demo");
    Ok(dir.display().to_string())
}

/// Saves an image pasted into a chat box (raw bytes; `x-ext` header png/jpg/gif/webp/tiff) as
/// /tmp/hivey-pastes/paste-<ms>.<ext> and returns its path. The prompt then names the file, which
/// Claude Code reads like any image path.
#[tauri::command]
fn save_pasted_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("expected the image bytes".into());
    };
    if data.is_empty() || data.len() > 40 * 1024 * 1024 {
        return Err("image is empty or larger than 40 MB".into());
    }
    let ext = request.headers().get("x-ext").and_then(|v| v.to_str().ok()).unwrap_or("png");
    let ext = match ext {
        "png" | "jpg" | "gif" | "webp" | "tiff" => ext,
        "jpeg" => "jpg",
        _ => return Err(format!("unsupported image type {ext}")),
    };
    let dir = PathBuf::from("/tmp/hivey-pastes");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut path = dir.join(format!("paste-{ms}.{ext}"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("paste-{ms}-{n}.{ext}"));
        n += 1;
    }
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Appends a line from the UI to ~/Library/Logs/superapp/ui.log (blocked loads, render problems).
#[tauri::command]
fn ui_log(line: String) {
    use std::io::Write as _;
    let dir = home_dir().join("Library/Logs/superapp");
    let line: String = line.chars().take(4000).collect();
    tracing::info!("ui: {line}");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("ui.log")) {
        let _ = writeln!(f, "{line}");
    }
}

/// `SUPERAPP_OPEN=showcase` opens the Showcase chat at launch; `cg-last` the newest ChatGPT chat.
#[tauri::command]
fn startup_view() -> Option<String> {
    std::env::var("SUPERAPP_OPEN").ok()
}

// ---------- version and updates (the Settings page) ----------

/// The hivey checkout this app was built from (the app lives in its superapp/ folder); HIVEY_REPO wins.
fn hivey_repo() -> PathBuf {
    if let Some(r) = std::env::var_os("HIVEY_REPO") {
        return PathBuf::from(r);
    }
    let built = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    built.canonicalize().unwrap_or(built)
}

/// Where `hivey update` (scripts/build-app.sh) installs the app.
fn installed_app() -> PathBuf {
    home_dir().join("Applications/hivey.app")
}

#[derive(Serialize)]
struct AppInfo {
    /// The hivey version this app was built with.
    app_version: String,
    /// `hivey --version` of the installed hivey command, e.g. "hivey 0.9.131".
    hivey: String,
    /// The commit the installed hivey was built from (~/.local/state/hivey/installed-commit).
    commit: String,
    repo: String,
    /// The running app is the one `hivey update` installs (else an older copy, e.g. a build folder).
    installed: bool,
}

#[tauri::command]
async fn app_info(app: AppHandle) -> Result<AppInfo, String> {
    let mut v = cmd("hivey");
    v.arg("--version");
    let hivey = match run_cmd(v, Duration::from_secs(10)).await {
        Ok(o) if o.code == 0 => o.stdout.trim().to_string(),
        _ => String::new(),
    };
    let commit = std::fs::read_to_string(home_dir().join(".local/state/hivey/installed-commit"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let installed = std::env::current_exe()
        .ok()
        .and_then(|e| e.canonicalize().ok())
        .is_some_and(|e| installed_app().canonicalize().is_ok_and(|a| e.starts_with(a)));
    Ok(AppInfo {
        app_version: app.package_info().version.to_string(),
        hivey,
        commit,
        repo: hivey_repo().display().to_string(),
        installed,
    })
}

#[derive(Serialize)]
struct UpdateCheck {
    /// The version on origin/main (its Cargo.toml).
    latest: String,
    /// origin/main's short commit.
    latest_commit: String,
    /// New commits on origin/main that the installed hivey doesn't have.
    behind: u32,
}

async fn git(args: &[&str]) -> Result<String, String> {
    let mut c = cmd("git");
    c.arg("-C").arg(hivey_repo()).args(args);
    let o = run_cmd(c, Duration::from_secs(60)).await?;
    if o.code != 0 {
        return Err(o.stderr.trim().chars().take(300).collect());
    }
    Ok(o.stdout.trim().to_string())
}

#[tauri::command]
async fn check_update() -> Result<UpdateCheck, String> {
    git(&["fetch", "-q", "origin"]).await?;
    let latest_commit = git(&["rev-parse", "--short", "origin/main"]).await?;
    let toml = git(&["show", "origin/main:Cargo.toml"]).await?;
    let latest = toml
        .lines()
        .find_map(|l| l.strip_prefix("version = \"").and_then(|r| r.strip_suffix('"')))
        .unwrap_or("?")
        .to_string();
    let installed = std::fs::read_to_string(home_dir().join(".local/state/hivey/installed-commit"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let behind = if installed.is_empty() {
        1
    } else {
        git(&["rev-list", "--count", &format!("{installed}..origin/main")])
            .await
            .ok()
            .and_then(|n| n.parse().ok())
            .unwrap_or(1)
    };
    Ok(UpdateCheck { latest, latest_commit, behind })
}

/// One `hivey update` at a time.
static UPDATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Clone, Serialize)]
struct UpdateDone {
    code: i32,
}

/// Runs `hivey update` (pull, build, install hivey and its skills, rebuild this app when it changed),
/// sending its output as "update-line" events and the exit code as "update-done".
#[tauri::command]
async fn run_update(app: AppHandle) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    if UPDATING.swap(true, Ordering::SeqCst) {
        return Err("an update is already running".into());
    }
    let mut c = cmd("hivey");
    c.arg("update")
        .current_dir(hivey_repo())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(false);
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => {
            UPDATING.store(false, Ordering::SeqCst);
            return Err(format!("could not start hivey update: {e}"));
        }
    };
    let (Some(out), Some(err)) = (child.stdout.take(), child.stderr.take()) else {
        UPDATING.store(false, Ordering::SeqCst);
        return Err("no output from hivey update".into());
    };
    let app_err = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(err).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app_err.emit("update-line", line);
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(out).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app.emit("update-line", line);
        }
        let code = match child.wait().await {
            Ok(s) => s.code().unwrap_or(-1),
            Err(_) => -1,
        };
        UPDATING.store(false, Ordering::SeqCst);
        let _ = app.emit("update-done", UpdateDone { code });
    });
    Ok(())
}

/// Quits and opens the installed app (the new version after an update).
#[tauri::command]
fn restart_app(app: AppHandle) -> Result<(), String> {
    let target = installed_app();
    if !target.is_dir() {
        app.restart();
    }
    // Open it a moment after this one has quit, so the new one is a fresh start, not this window.
    std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg("sleep 1; open \"$0\"")
        .arg(&target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not reopen the app: {e}"))?;
    app.exit(0);
    Ok(())
}

// ---------- the menu in its own window ----------

/// Where the popped-out menu window was last (physical pixels), so it opens there again.
fn menu_pos_file() -> PathBuf {
    home_dir().join(".hivey/superapp/menu-window.json")
}

/// Opens the menu in its own small window (above other windows, movable anywhere) or closes it.
#[tauri::command]
fn menu_window(app: AppHandle, open: bool) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("menu") {
        if open {
            let _ = w.set_focus();
        } else {
            w.close().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    if !open {
        return Ok(());
    }
    let w = tauri::WebviewWindowBuilder::new(&app, "menu", tauri::WebviewUrl::App("index.html?menu=1".into()))
        .title("hivey")
        .inner_size(270.0, 600.0)
        .min_inner_size(200.0, 160.0)
        .always_on_top(true)
        // A real (transparent) title bar above the menu, not one laid over it: macOS moves the window
        // from it itself. Over the page (Overlay), clicks in that strip stopped reaching anything after
        // a resize and the menu could not be moved.
        .title_bar_style(tauri::TitleBarStyle::Transparent)
        .background_color(tauri::window::Color(17, 20, 29, 255))
        .hidden_title(true)
        // While another app is active, the first click on the menu acts (macOS would only use it to
        // bring hivey forward, and the chat or page clicked would not open).
        .accept_first_mouse(true)
        .build()
        .map_err(|e| format!("could not open the menu window: {e}"))?;
    let saved = std::fs::read_to_string(menu_pos_file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    if let Some(v) = saved {
        if let (Some(x), Some(y)) = (v["x"].as_i64(), v["y"].as_i64()) {
            let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
        }
        if let (Some(wd), Some(ht)) = (v["w"].as_u64(), v["h"].as_u64()) {
            let _ = w.set_size(tauri::PhysicalSize::new(wd as u32, ht as u32));
        }
    }
    Ok(())
}

// hivey: ---------- the ⭐ Favorites bar in its own window ----------

/// Where the Favorites bar window was last (physical pixels), so it opens there again.
fn favs_pos_file() -> PathBuf {
    home_dir().join(".hivey/superapp/favorites-window.json")
}

/// The same for the 📋 Tasks bar (the favorites' current tasks).
fn favtasks_pos_file() -> PathBuf {
    home_dir().join(".hivey/superapp/favorite-tasks-window.json")
}

/// Opens the ⭐ Favorites bar (the agents you starred on the fleet page) in its own thin window, above
/// other windows and movable anywhere, or closes it. tasks: the 📋 Tasks bar instead (each favorite's
/// current task, from the fleet's Tasks page), a window of its own.
#[tauri::command]
fn favorites_window(app: AppHandle, open: bool, tasks: Option<bool>) -> Result<(), String> {
    let tasks = tasks.unwrap_or(false);
    let (label, url, title, pos) = if tasks {
        ("favtasks", "index.html?favs=tasks", "hivey · favorite tasks", favtasks_pos_file())
    } else {
        ("favs", "index.html?favs=1", "hivey · favorites", favs_pos_file())
    };
    if let Some(w) = app.get_webview_window(label) {
        if open {
            let _ = w.show();
            let _ = w.set_focus();
        } else {
            w.close().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    if !open {
        return Ok(());
    }
    let w = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(560.0, 104.0)
        .min_inner_size(170.0, 80.0)
        .always_on_top(true)
        // as the popped-out menu: a real transparent title bar to move it by, and the first click acts
        .title_bar_style(tauri::TitleBarStyle::Transparent)
        .background_color(tauri::window::Color(17, 20, 29, 255))
        .hidden_title(true)
        .accept_first_mouse(true)
        .build()
        .map_err(|e| format!("could not open the favorites bar: {e}"))?;
    restore_window(&w, &pos);
    Ok(())
}

/// What the Favorites bar shows: the starred agent names (fleet settings) and the fleet's agents, slimmed
/// to what a card needs (no screen text). Read through curl: the app's pages may not fetch 127.0.0.1.
/// hivey: Claude Code's plan usage for the menu's usage bar: the `rate_limits` (5-hour and 7-day windows)
/// that the Claude Code status line (ai-quota's statusline-quota.sh) caches after each response, and when.
#[tauri::command]
fn claude_usage() -> Value {
    let path = home_dir().join(".cache/ai-quota/claude.json");
    let Ok(text) = std::fs::read_to_string(&path) else { return Value::Null };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return Value::Null };
    let at = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());
    serde_json::json!({ "rate_limits": v["rate_limits"], "at": at })
}

#[tauri::command]
async fn fleet_favorites() -> Result<Value, String> {
    let base = fleet_url().await?;
    let mut c = cmd("curl");
    c.args(["-s", "-m", "10"]).arg(format!("{base}fleet.json"));
    let o = run_cmd(c, Duration::from_secs(15)).await?;
    let data: Value = serde_json::from_str(&o.stdout).map_err(|_| "the fleet server did not answer with its agents".to_string())?;
    // the starred names, from the same server (its URL resolved once: the bar asks every 5 s)
    let origin = base.trim_end_matches("/fleet/").to_string();
    let mut c = cmd("curl");
    c.args(["-s", "-m", "10", "-X", "POST", "-H", "Content-Type: application/json", "-H"])
        .arg(format!("Origin: {origin}"))
        .args(["--data", "{}"])
        .arg(format!("{origin}/hv-fleet-settings"));
    let o = run_cmd(c, Duration::from_secs(15)).await?;
    let settings: Value = serde_json::from_str(&o.stdout).map_err(|_| "the fleet server did not answer with its settings".to_string())?;
    // hivey: wiki (its newest pages and reports): 📊 on a favorite opens its newest report
    const KEEP: [&str; 21] = [
        "id", "pane", "hv_session", "name", "emoji", "status", "hibernated", "asleep", "stopped", "outside", "superapp",
        "session", "cwd", "cli_id", "role", "swarm", "schedules", "last_activity", "you_at", "task_log", "wiki",
    ];
    let agents: Vec<Value> = data["agents"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|a| {
                    let mut m = serde_json::Map::new();
                    for k in KEEP {
                        if let Some(v) = a.get(k) {
                            m.insert(k.to_string(), v.clone());
                        }
                    }
                    m.insert("needs_you".into(), a["summary"]["needs_you"].clone());
                    m.insert("bubble".into(), a["summary"]["bubble"].clone());
                    // the 📋 Tasks bar's title: the model's few words for your task, else its current job
                    m.insert("task".into(), a["summary"]["task"].clone());
                    m.insert("job".into(), a["summary"]["job"].clone());
                    Value::Object(m)
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(serde_json::json!({ "favorites": settings["favorites"], "agents": agents }))
}

/// Brings the app's main window forward after a click in the popped-out menu. With Stage Manager on, the
/// main window can sit in another stage, and focusing it does not move it into the menu's: hiding and
/// showing the app first puts both windows in one stage.
#[tauri::command]
async fn raise_main(app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window("main").ok_or("no main window")?;
    // Only when the main window is not on screen already: hiding the app shows what is behind it (a
    // terminal) for a moment, so a main window right beside the menu just gets the focus.
    #[cfg(target_os = "macos")]
    if stage_manager_on() && !main_on_screen(&app, &w).await {
        app.hide().map_err(|e| e.to_string())?;
        // AppKit finishes hiding after the call returns, sometimes well after: a show that lands before
        // the hide finished is undone and the app stays hidden (another app, e.g. Terminal, in front).
        // So wait until the window is really gone (hidden windows report not visible), then show.
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            if !w.is_visible().unwrap_or(false) {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
        for _ in 0..20 {
            app.show().map_err(|e| e.to_string())?;
            tokio::time::sleep(Duration::from_millis(100)).await;
            if w.is_visible().unwrap_or(true) {
                break;
            }
        }
    }
    let _ = w.unminimize();
    w.show().map_err(|e| e.to_string())?;
    w.set_focus().map_err(|e| e.to_string())?;
    // Make sure it ended up in front; ask again if not (a late hide or another app took the focus).
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if w.is_focused().unwrap_or(true) {
            break;
        }
        #[cfg(target_os = "macos")]
        let _ = app.show();
        let _ = w.show();
        let _ = w.set_focus();
    }
    Ok(())
}

/// Whether the main window shows on screen now (part of it at least). A window Stage Manager keeps in
/// another stage reports itself occluded. Read on the main thread, as AppKit wants.
#[cfg(target_os = "macos")]
async fn main_on_screen(app: &AppHandle, w: &tauri::WebviewWindow) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let win = w.clone();
    let asked = app.run_on_main_thread(move || {
        let on = win.ns_window().ok().filter(|p| !p.is_null()).map(|p| {
            // SAFETY: tauri hands back this window's live NSWindow pointer, read here on the main thread.
            let ns = unsafe { &*(p as *const objc2_app_kit::NSWindow) };
            ns.isVisible() && ns.occlusionState().contains(objc2_app_kit::NSWindowOcclusionState::Visible)
        });
        let _ = tx.send(on.unwrap_or(false));
    });
    if asked.is_err() {
        return false;
    }
    for _ in 0..50 {
        if let Ok(on) = rx.try_recv() {
            ui_log(format!("raise_main: main window on screen: {on}"));  // also traced
            return on;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

#[cfg(target_os = "macos")]
fn stage_manager_on() -> bool {
    std::process::Command::new("/usr/bin/defaults")
        .args(["read", "com.apple.WindowManager", "GloballyEnabled"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
        .unwrap_or(false)
}

/// Opens one agent's ⓘ Details (the fleet page's panel, kept current) in its own window, above the others
/// and movable anywhere; when it is open already it switches to this agent.
#[tauri::command]
async fn details_window(app: AppHandle, id: String, only_if_open: Option<bool>, wiki: Option<String>) -> Result<(), String> {
    if id.is_empty() || id.len() > 200 || !id.chars().all(|c| c.is_ascii_alphanumeric() || ":/._- ".contains(c)) {
        return Err("bad agent id".into());
    }
    let enc: String = id.chars().map(|c| match c { '/' => "%2F".to_string(), ' ' => "%20".to_string(), _ => c.to_string() }).collect();
    // Opening an agent's chat only switches a Details window that is already open; ⓘ Details opens it.
    if only_if_open.unwrap_or(false) && app.get_webview_window("details").is_none() {
        return Ok(());
    }
    let mut url: tauri::Url = format!("{}?details={enc}", fleet_url().await?).parse().map_err(|e| format!("bad url: {e}"))?;
    // hivey: 📊 on a favorite: Details opens on that wiki page (the fleet server checks the path when it reads it)
    if let Some(w) = wiki.filter(|w| !w.is_empty() && w.len() <= 500) {
        url.query_pairs_mut().append_pair("wiki", &w);
    }
    if let Some(w) = app.get_webview_window("details") {
        w.navigate(url).map_err(|e| e.to_string())?;
        let _ = w.set_focus();
        return Ok(());
    }
    // ✕ Close on the page goes to /hv-close-details: close this window instead (a page can't close a window it didn't open)
    let closer = app.clone();
    let w = tauri::WebviewWindowBuilder::new(&app, "details", tauri::WebviewUrl::External(url))
        .on_navigation(move |u| {
            if u.path() != "/hv-close-details" {
                return true;
            }
            let app = closer.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(w) = app.get_webview_window("details") {
                    let _ = w.close();
                }
            });
            false
        })
        .title("hivey · details")
        .inner_size(470.0, 780.0)
        .min_inner_size(300.0, 240.0)
        .always_on_top(true)
        .build()
        .map_err(|e| format!("could not open the details window: {e}"))?;
    restore_window(&w, &details_pos_file());
    Ok(())
}

fn details_pos_file() -> PathBuf {
    home_dir().join(".hivey/superapp/details-window.json")
}

/// Puts a window where (and as big as) it was last time.
fn restore_window(w: &tauri::WebviewWindow, file: &std::path::Path) {
    let Some(v) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return };
    if let (Some(x), Some(y)) = (v["x"].as_i64(), v["y"].as_i64()) {
        let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    }
    if let (Some(wd), Some(ht)) = (v["w"].as_u64(), v["h"].as_u64()) {
        let _ = w.set_size(tauri::PhysicalSize::new(wd as u32, ht as u32));
    }
}

fn save_menu_window(w: &tauri::Window) {
    let file = match w.label() {
        "details" => details_pos_file(),
        "favs" => favs_pos_file(),
        "favtasks" => favtasks_pos_file(),
        _ => menu_pos_file(),
    };
    save_window(w, &file);
}

fn save_window(w: &tauri::Window, path: &std::path::Path) {
    let path = path.to_path_buf();
    let (Ok(p), Ok(sz)) = (w.outer_position(), w.inner_size()) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, serde_json::json!({ "x": p.x, "y": p.y, "w": sz.width, "h": sz.height }).to_string());
}

pub fn run() {
    tracing_subscriber::fmt().with_writer(std::io::stderr).init();
    let result = tauri::Builder::default()
        .manage(Running::default())
        .on_window_event(|w, ev| match (w.label(), ev) {
            ("menu" | "details" | "favs" | "favtasks", tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) => save_menu_window(w),
            // hivey: closing the Favorites bar window turns it off in Settings too
            ("favs", tauri::WindowEvent::Destroyed) => {
                let _ = w.app_handle().emit_to("main", "favs-closed", ());
            }
            ("favtasks", tauri::WindowEvent::Destroyed) => {
                let _ = w.app_handle().emit_to("main", "favtasks-closed", ());
            }
            // Closing the menu window puts the menu back in the app.
            ("menu", tauri::WindowEvent::Destroyed) => {
                let _ = w.app_handle().emit_to("main", "menu-closed", ());
            }
            // Closing the app's window quits, menu window included.
            ("main", tauri::WindowEvent::Destroyed) => w.app_handle().exit(0),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            home,
            save_pasted_image,
            claude_send,
            claude_stop,
            hivey_agents,
            hivey_panes,
            pane_send,
            pane_keys,
            hivey_send,
            agent_transcript,
            chatgpt_send,
            chatgpt_release,
            chatgpt_reread,
            chatgpt_status,
            open_external,
            demo_dir,
            fleet_url,
            publish_desks,
            startup_view,
            ui_log,
            app_info,
            check_update,
            run_update,
            restart_app,
            menu_window,
            raise_main,
            details_window,
            favorites_window,
            fleet_favorites,
            claude_usage,
            fleet_settings,
            agent_terminal,
            adopt_outside,
            pet_list,
            pet_use
        ])
        .run(tauri::generate_context!());
    if let Err(e) = result {
        tracing::error!("superapp failed: {e}");
        std::process::exit(1);
    }
}
