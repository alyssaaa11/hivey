import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import DOMPurify from "dompurify";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalPosition } from "@tauri-apps/api/window";
import { applyEvent, applyLines, userMessage, type Chat } from "./lib/claude";
import { UsageBar } from "./UsageBar";
import { loadUsageBar, USAGE_BAR_KEY } from "./lib/usage";
import { loadPromptColor, PROMPT_COLORS, savePromptColor } from "./lib/promptColor";
import { api, initHome, onClaude, onUpdate, type AppInfo, type FleetSettings, type Swarm, type UpdateCheck } from "./lib/api";
import { findMedia } from "./lib/media";
import { Conversation } from "./render/MessageView";
import { Lightbox } from "./render/Lightbox";
import { showcase } from "./lib/showcase";
import { buildDesks } from "./lib/desks";
import { agentChats, type AgentChat, type Pane } from "./lib/agents";
import { resetChatButtons, saveChatButtons, setExplainAlways, useChatButtons, useExplainAlways, withExplain, type ChatButton } from "./lib/chatButtons";
import { Markdown } from "./render/Markdown";
import type { FavOpen } from "./FavBar";
import { chatAsk, detailsAsk, FAV_CLICK_KEY, FAV_CLICKS, FAVS_OUT_KEY, FAVTASKS_OUT_KEY, loadFavClick, type FavClick } from "./lib/favorites";
import { MediaStrip } from "./render/Media";
import { QuestionCard } from "./render/QuestionCard";
import { isAnswered, parsePending, type KeyStep, type PendingQuestion } from "./lib/questions";

// ---------- persisted Claude chats ----------

interface Settings {
  cwd: string;
  model: string;
  permissionMode: string;
  rich: boolean;
}
interface ClaudeChat {
  id: string;
  title: string;
  chat: Chat;
  settings: Settings;
  /** For the hivey fleet's Tasks wall: when you last and first wrote, what, and the last activity (ms). */
  youAt?: number;
  youFirstAt?: number;
  youSaid?: string;
  activeAt?: number;
  /** Messages you sent while Claude was working: they go in, together, as the next message when the turn ends. */
  queued?: string[];
}
const DEFAULTS: Settings = { cwd: "~", model: "opus", permissionMode: "default", rich: true };
/** The folder new Claude chats start in (⚙ Settings → Claude chats): the hivey agent's folder unless changed. */
const DEFAULT_CWD_KEY = "superapp.defaultCwd.v1";
const DEFAULT_CWD = "~/.hivey/agent";
const defaultCwd = () => localStorage.getItem(DEFAULT_CWD_KEY)?.trim() || DEFAULT_CWD;
/** The permissions new Claude chats start with: "bypass all" like a hivey agent (--dangerously-skip-permissions),
 *  since the app can't show Claude Code's approval prompts (in "ask" mode every such tool is denied). */
const DEFAULT_PERMS_KEY = "superapp.defaultPerms.v1";
const PERMISSION_MODES: [string, string][] = [["bypassPermissions", "bypass all (like a hivey agent)"], ["acceptEdits", "accept edits"], ["plan", "plan only"], ["default", "ask (deny in app)"]];
const defaultPerms = () => { const v = localStorage.getItem(DEFAULT_PERMS_KEY) ?? ""; return PERMISSION_MODES.some(([k]) => k === v) ? v : "bypassPermissions"; };
const STORE = "superapp.chats.v1";

function loadChats(): Record<string, ClaudeChat> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, ClaudeChat>;
    for (const c of Object.values(raw)) c.chat.busy = false;
    return raw;
  } catch {
    return {};
  }
}
const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

type View = { type: "claude"; id: string } | { type: "agent"; pane: string; name?: string; from?: string; details?: boolean; outside?: AgentChat; report?: string; n?: number } | { type: "chatgpt"; id: string } | { type: "showcase" } | { type: "settings" } | { type: "fleet"; v: string; pick?: string; n?: number };

/** Going back to the page open before this one (each page's ← Back pill, ⌘← or ⌘[). */
const BackCtx = createContext<(() => void) | null>(null);
function BackButton({ floating }: { floating?: boolean }) {
  const back = useContext(BackCtx);
  if (!back) return null;
  return <button className={`back-btn${floating ? " floating" : ""}`} onClick={back} title="Back to the page open before (⌘←)">← Back</button>;
}

// ---------- composer ----------

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/tiff": "tiff" };

function Composer({ onSend, busy, onStop, placeholder, queueWhileBusy, imagePaste }: { onSend: (t: string) => void; busy?: boolean; onStop?: () => void; placeholder: string; queueWhileBusy?: boolean; imagePaste?: boolean }) {
  const [text, setText] = useState("");
  /** Pasted images: their saved path (as written in the text) and a preview. */
  const [images, setImages] = useState<{ path: string; url: string }[]>([]);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const shown = images.filter((i) => text.includes(i.path));
  const send = () => {
    const t = text.trim();
    if (!t || (busy && !queueWhileBusy)) return;
    onSend(t);
    setText("");
    images.forEach((i) => URL.revokeObjectURL(i.url));
    setImages([]);
  };
  /** An image on the clipboard (a screenshot) is saved to a file and its path goes in at the cursor:
   *  Claude Code reads image paths named in a prompt. */
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!imagePaste) return;
    const files = Array.from(e.clipboardData.items)
      .filter((it) => it.kind === "file" && IMAGE_EXT[it.type])
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f);
    if (!files.length) return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart, end = el.selectionEnd;
    setPasteNote("saving image…");
    Promise.all(files.map(async (f) => {
      const path = await api.savePastedImage(new Uint8Array(await f.arrayBuffer()), IMAGE_EXT[f.type]);
      return { path, url: URL.createObjectURL(f) };
    })).then((saved) => {
      setPasteNote(null);
      setImages((cur) => [...cur, ...saved]);
      const insert = saved.map((s) => s.path).join(" ");
      setText((cur) => {
        const before = cur.slice(0, start), after = cur.slice(end);
        const lead = before && !/\s$/.test(before) ? " " : "";
        const trail = /^\s/.test(after) ? "" : " ";
        const pos = before.length + lead.length + insert.length + trail.length;
        requestAnimationFrame(() => area.current?.setSelectionRange(pos, pos));
        return `${before}${lead}${insert}${trail}${after}`;
      });
    }, (err) => setPasteNote(`image not pasted: ${err}`));
  };
  return (
    <div className="composer-wrap">
      {(shown.length > 0 || pasteNote) && (
        <div className="composer-images">
          {shown.map((i) => (
            <span key={i.path} className="composer-image" title={i.path}>
              <img src={i.url} alt="" />
              <button className="link" title="Remove this image" onClick={() => setText((cur) => cur.replace(i.path, "").replace(/ {2,}/g, " "))}>×</button>
            </span>
          ))}
          {pasteNote && <span className="muted small">{pasteNote}</span>}
        </div>
      )}
    <div className="composer">
      <textarea
        ref={area}
        value={text}
        placeholder={placeholder}
        rows={Math.min(10, Math.max(2, text.split("\n").length))}
        onChange={(e) => setText(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {busy && queueWhileBusy && text.trim() ? (
        <button className="primary" onClick={send} title="Sent when Claude finishes this turn">Queue</button>
      ) : busy && onStop ? (
        <button className="primary stop" onClick={onStop}>Stop</button>
      ) : (
        <button className="primary" onClick={send} disabled={busy || !text.trim()}>Send</button>
      )}
    </div>
    </div>
  );
}

function useAutoScroll(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  const onScroll = () => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  return { ref, onScroll };
}

// ---------- Claude chat ----------

function ClaudeView({ c, update, onSend, onStop }: {
  c: ClaudeChat;
  update: (f: (c: ClaudeChat) => ClaudeChat) => void;
  onSend: (t: string) => void;
  onStop: () => void;
}) {
  const { ref, onScroll } = useAutoScroll(c.chat.messages);
  const set = (k: keyof Settings, v: string | boolean) => update((x) => ({ ...x, settings: { ...x.settings, [k]: v } }));
  return (
    <div className="pane">
      <div className="toolbar">
        <BackButton />
        <input className="title-input" value={c.title} onChange={(e) => update((x) => ({ ...x, title: e.target.value }))} />
        <label>folder <input value={c.settings.cwd} onChange={(e) => set("cwd", e.target.value)} disabled={!!c.chat.sessionId} title={c.chat.sessionId ? "fixed once the chat started" : ""} /></label>
        <label>model
          <select value={c.settings.model} onChange={(e) => set("model", e.target.value)}>
            <option value="opus">Opus</option>
            <option value="sonnet">Sonnet</option>
            <option value="haiku">Haiku</option>
          </select>
        </label>
        <label>permissions
          <select value={c.settings.permissionMode} onChange={(e) => set("permissionMode", e.target.value)}>
            {PERMISSION_MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={c.settings.rich} onChange={(e) => set("rich", e.target.checked)} /> rich</label>
        {c.chat.costUsd !== undefined && <span className="muted small">${c.chat.costUsd.toFixed(3)}</span>}
      </div>
      <ColumnHandles />
      <div className="scroll" ref={ref} onScroll={onScroll}>
        {c.chat.messages.length === 0 && (
          <div className="empty">
            <h2>New Claude chat</h2>
            <p className="muted">Runs Claude Code on your subscription. Answers can include tables, diagrams, charts, math, images, video and audio.</p>
          </div>
        )}
        <Conversation messages={c.chat.messages} onReply={c.chat.busy ? undefined : onSend} />
        {c.chat.error && <div className="error">{c.chat.error}</div>}
      </div>
      {!!c.queued?.length && (
        <div className="queued-list">
          {c.queued.map((q, i) => (
            <div key={i} className="msg user queued">
              <div className="bubble"><Markdown text={q} /></div>
              <div className="queued-note">
                {c.chat.busy ? "queued · sent when Claude finishes" : "queued · goes with your next message"}
                <button className="x" title="Don't send this" onClick={() => update((x) => ({ ...x, queued: (x.queued ?? []).filter((_, j) => j !== i) }))}>×</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Composer onSend={onSend} busy={c.chat.busy} onStop={onStop} queueWhileBusy imagePaste placeholder="Enter your prompt here…" />
    </div>
  );
}

// ---------- hivey agent ----------

/** The agent's ⓘ Details from the fleet page (its reports, wiki pages, log), kept current, beside its chat. */
function AgentDetails({ id, report }: { id: string; report?: string }) {
  const [base, setBase] = useState<string | null>(null);
  useEffect(() => {
    api.fleetUrl().then(setBase, () => setBase(null));
  }, []);
  return (
    <aside className="agent-details">
      {base ? <iframe key={report ?? ""} src={`${base}?details=${encodeURIComponent(id)}&embed=1${report ? `&wiki=${encodeURIComponent(report)}` : ""}`} title="Agent details" /> : <div className="muted small pad">loading its details…</div>}
    </aside>
  );
}

function AgentView({ a, detailsMode, openDetails, report, ask, onMoved }: { a: AgentChat; detailsMode: string; openDetails?: boolean; report?: string; ask?: number; onMoved?: (pane: string) => void }) {
  const [moving, setMoving] = useState<"ask" | "busy" | null>(null);
  const [showDetails, setShowDetails] = useState(!!openDetails); // only when asked for (ⓘ Details here or on its card)
  // hivey: ⓘ or 📊 on a favorite while this chat is already open: show Details again (ask changes each click)
  useEffect(() => { if (openDetails && ask) setShowDetails(true); }, [openDetails, ask]);
  // ✕ Close inside the Details panel beside the chat (the fleet page in its iframe asks to be hidden)
  useEffect(() => {
    const onClose = (e: MessageEvent) => { if (e.data && e.data.hivey === "close-details") setShowDetails(false); };
    window.addEventListener("message", onClose);
    return () => window.removeEventListener("message", onClose);
  }, []);
  const [chat, setChat] = useState<Chat>({ messages: [] });
  const [note, setNote] = useState<string | null>(null);
  // The question it waits on in its terminal (its log often gets it only once answered).
  const [pendingRaw, setPendingRaw] = useState<PendingQuestion | null>(null);
  const pos = useRef<{ file: string | null; offset: number }>({ file: null, offset: 0 });
  const { ref, onScroll } = useAutoScroll(chat.messages);

  useEffect(() => {
    pos.current = { file: null, offset: 0 };
    setChat({ messages: [] });
    setPendingRaw(null);
    let stop = false;
    const tick = async () => {
      try {
        // This chat's own session log when hivey knows it (none yet: empty), else the folder's newest log.
        const r = await api.agentTranscript(a.cwd, a.session, pos.current.file, pos.current.offset);
        if (stop) return;
        pos.current = { file: r.file, offset: r.offset };
        const p = parsePending(r.pending);
        setPendingRaw((old) => (JSON.stringify(old) === JSON.stringify(p) ? old : p));
        if (r.reset) setChat(applyLines({ messages: [] }, r.lines));
        else if (r.lines.length) setChat((c) => applyLines(c, r.lines));
        setNote(r.file ? null : "No Claude Code session log for this chat yet.");
      } catch (e) {
        if (!stop) setNote(String(e));
      }
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [a.cwd, a.session]);

  // Gone once the log has its answer (also after Esc in the terminal, which no hook reports).
  const pending = pendingRaw && !isAnswered(pendingRaw, chat.messages) ? pendingRaw : null;
  const answer = async (steps: KeyStep[]) => {
    for (const s of steps) await api.paneKeys(a.paneId ?? a.id, s.keys, s.text, s.after, a.hv);
  };
  // While a question is open, Enter in its terminal would pick the highlighted option: typed
  // text answers a lone single-select question, otherwise the composer waits.
  const typedAnswer = pending && pending.questions.length === 1 && !pending.questions[0].multiSelect;
  // 🎨 Explain better switched on (and shown): every prompt you type here carries its note
  const chatButtons = useChatButtons();
  const explainOn = useExplainAlways();
  const explainBtn = explainOn ? chatButtons.find((b) => b.id === "explain" && !b.hidden) : undefined;
  const send = (t: string) => {
    if (pending) {
      if (!typedAnswer) return setNote("answer the question above first");
      answer([{ keys: Array(pending.questions[0].options.length).fill("down"), text: t, after: ["enter"] }]).then(
        () => setNote(null),
        (e) => setNote(`not sent: ${e}`),
      );
      return;
    }
    const done = () => setNote(a.swarm ? null : "sent to the pane");
    const fail = (e: unknown) => setNote(`not sent: ${e}`);
    if (a.swarm && a.agentKey) api.hiveySend(a.swarm, a.agentKey, t, false, a.hv).then(done, fail);
    else api.paneSend(a.paneId ?? a.id, t, a.hv).then(done, fail);
  };

  return (
    <div className="with-details">
    <div className="pane">
      <div className="toolbar">
        <BackButton />
        <strong>{a.group} / {a.title}</strong>
        <span className={`badge ${a.status}`}>{a.status}</span>
        <span className="muted small">{a.kind ?? "agent"} · {a.outside ? "outside hivey" : a.main ? "swarm agent" : "side chat"} · {a.cwd}</span>
        <button className="details-toggle" title={a.outside ? "Bring its terminal tab to the front" : "Open its terminal: only this agent in a new window, or hivey on it (Settings → Agent terminals)"}
          onClick={() => { setNote("opening its terminal…"); api.agentTerminal(a.id).then((m) => setNote(m || null), (e) => setNote(`terminal: ${e}`)); }}>🖥️ Terminal</button>
        {detailsMode === "window" ? (
          <button className="details-toggle" onClick={() => api.detailsWindow(a.id).catch((err) => api.uiLog(`details window: ${err}`))} title="Its reports, last report, wiki and log, in their own window">ⓘ Details</button>
        ) : (
          <button className="details-toggle" onClick={() => setShowDetails((x) => !x)} title="Its reports, last report, wiki and log, beside the chat">ⓘ {showDetails ? "Hide details" : "Details"}</button>
        )}
      </div>
      <ColumnHandles />
      <div className="scroll" ref={ref} onScroll={onScroll}>
        {a.kind && a.kind !== "claude" && <div className="muted">Rich transcripts are read from Claude Code session logs; this chat runs on {a.kind}.</div>}
        <Conversation messages={chat.messages} label={a.title} onReply={a.outside || pending ? undefined : send} working={a.status === "working" && !pending} />
        {pending && <QuestionCard key={pending.tool_use_id ?? JSON.stringify(pending.questions)} q={pending} label={a.title} onSend={a.outside ? undefined : answer} />}
        {note && <div className="muted small">{note}</div>}
      </div>
      <div className="chat-actions">
        <span className="agent-cmds"><button className="to-prompt" title="Scroll up to your last prompt (click again for the one before)"
          onClick={() => jumpToPrompt(ref.current)}>⬆ My prompt</button></span>
        {!pending && <AgentCommands a={a} onNote={setNote} send={send} />}
        <ContextMeter context={chat.context} />
      </div>
      {a.outside ? (
        <div className="outside-move">
          {moving === "ask" ? (
            <>
              <span>It closes in its terminal tab and continues here, in a new workspace of hivey, with the whole conversation.</span>
              <button className="primary" onClick={() => {
                setMoving("busy");
                setNote("moving it into hivey…");
                api.adoptOutside(a.id).then((pane) => { setNote(null); onMoved?.(pane); }, (e) => { setMoving(null); setNote(`not moved: ${e}`); });
              }}>Move it</button>
              <button onClick={() => setMoving(null)}>Cancel</button>
            </>
          ) : (
            <>
              <span>It runs in a terminal outside hivey, so messages can't be sent from here.</span>
              <button className="primary" disabled={moving === "busy" || a.status === "working"} title={a.status === "working" ? "It is working: move it when it is idle" : "Continue this chat inside hivey, where you can message it from here"}
                onClick={() => setMoving("ask")}>⇢ Move into hivey</button>
              {a.status === "working" && <span className="outside-hint">You can move it when it finishes working.</span>}
            </>
          )}
        </div>
      ) : (
      <Composer
        imagePaste
        onSend={(t) => send(explainBtn && !pending ? withExplain(t, explainBtn.prompt) : t)}
        busy={!!pending && !typedAnswer}
        placeholder={pending ? (typedAnswer ? "Type your own answer to the question above…" : "Answer the question above…") : "Enter your prompt here…"}
      />
      )}
    </div>
    {detailsMode !== "window" && showDetails && <AgentDetails id={a.id} report={openDetails ? report : undefined} key={`${report ?? ""}:${ask ?? 0}`} />}
    </div>
  );
}

/** hivey: ⬆ My prompt: scroll the chat up to your last prompt above what is on screen, so each
 *  click goes one prompt further back; the bubble flashes so you spot it. */
function jumpToPrompt(el: HTMLElement | null) {
  if (!el) return;
  const top = el.getBoundingClientRect().top;
  const mine = [...el.querySelectorAll<HTMLElement>(".msg.user:not(.queued) .bubble")];
  const target = [...mine].reverse().find((b) => b.getBoundingClientRect().top - top < -4) ?? mine[mine.length - 1];
  if (!target) return;
  el.scrollTo({ top: el.scrollTop + target.getBoundingClientRect().top - top - 12, behavior: "smooth" });
  target.classList.remove("flash");
  void target.offsetWidth;  // restart the flash on a second click
  target.classList.add("flash");
}

/** How full its context is: tokens used of the model's window, from its session log's last reply. */
function ContextMeter({ context }: { context?: { used: number; window: number } }) {
  if (!context) return null;
  const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`);
  const pct = Math.min(100, Math.round((context.used / context.window) * 100));
  const left = 100 - pct;
  const level = left <= 10 ? "low" : left <= 25 ? "mid" : "ok";
  return (
    <span className={`context-meter ${level}`} title={`${context.used.toLocaleString()} of ${context.window.toLocaleString()} tokens in its context. Compact to free it.`}>
      <span className="cm-bar"><span style={{ width: `${pct}%` }} /></span>
      <span className="cm-text">{left}% context left · {k(context.used)} / {k(context.window)}</span>
    </span>
  );
}

/** The auto-compact sizes the 📏 button offers, and the last one picked per agent (this Mac only:
 *  Claude Code doesn't say which one a session uses). */
const AUTOCOMPACT_SIZES = [100_000, 200_000, 400_000, 1_000_000];
const AC_KEY = "superapp.autocompact.v1";
function autocompactOf(id: string): number | undefined {
  try { return JSON.parse(localStorage.getItem(AC_KEY) ?? "{}")[id]; } catch { return undefined; }
}
function setAutocompact(id: string, n: number) {
  try { const m = JSON.parse(localStorage.getItem(AC_KEY) ?? "{}"); m[id] = n; localStorage.setItem(AC_KEY, JSON.stringify(m)); } catch { /* not saved: the label just shows no size */ }
}

/** The chat's one-click buttons (⚙ Settings → Chat buttons): prompt buttons send their text like a typed
 *  message; the Claude Code commands /compact and /clear (two clicks: it wipes the conversation)
 *  are typed into its pane and only show for Claude agents. Compact and clear wait until it is idle. */
function AgentCommands({ a, onNote, send }: { a: AgentChat; onNote: (n: string | null) => void; send: (t: string) => void }) {
  const [armed, setArmed] = useState(false);
  const [picking, setPicking] = useState(false);
  // the inline editor: a new prompt button ("new"), or the id of the prompt button being changed
  const [editing, setEditing] = useState<string | null>(null);
  const [eName, setEName] = useState("");
  const [ePrompt, setEPrompt] = useState("");
  const buttons = useChatButtons();
  const explainOn = useExplainAlways();
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  if (a.outside) return null; // a terminal outside hivey: nothing can be sent from here
  const claude = !a.kind || a.kind === "claude"; // the commands are Claude Code's
  const busy = a.status === "working" || a.status === "blocked";
  const run = (cmd: string, done: string) =>
    api.paneSend(a.paneId ?? a.id, cmd, a.hv).then(() => onNote(done), (e) => onNote(`${cmd} failed: ${e}`));
  const shown = buttons.filter((b) => !b.hidden && (b.kind === "prompt" || claude));
  const hiddenOnes = buttons.filter((b) => b.hidden && (b.kind === "prompt" || claude));
  const openEditor = (b?: ChatButton) => { setEditing(b ? b.id : "new"); setEName(b?.label ?? ""); setEPrompt(b?.prompt ?? ""); };
  // × on a button: your own prompt buttons are deleted; the built-in ones are hidden (＋ shows them again)
  const remove = (b: ChatButton) => {
    saveChatButtons(b.kind === "prompt" && !["status", "explain", "wiki"].includes(b.id)
      ? buttons.filter((x) => x.id !== b.id)
      : buttons.map((x) => (x.id === b.id ? { ...x, hidden: true } : x)));
    onNote(`removed ${b.label}`);
  };
  const saveEditor = () => {
    const label = eName.trim(), text = ePrompt.trim();
    if (!label || !text) return;
    saveChatButtons(editing === "new"
      ? [...buttons, { id: `p${Date.now().toString(36)}`, label, kind: "prompt", prompt: text }]
      : buttons.map((x) => (x.id === editing ? { ...x, label, prompt: text } : x)));
    setEditing(null);
  };
  if (editing)
    return (
      <span className="agent-cmds cmd-editor">
        <input autoFocus value={eName} maxLength={40} placeholder="Name, e.g. 🧪 Run tests" onChange={(e) => setEName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter") saveEditor(); }} />
        <input className="cmd-prompt" value={ePrompt} placeholder="What it sends, e.g. Run the tests and tell me what fails." onChange={(e) => setEPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter") saveEditor(); }} />
        <button className="cmd-save" disabled={!eName.trim() || !ePrompt.trim()} onClick={saveEditor}>{editing === "new" ? "Add" : "Save"}</button>
        <button onClick={() => setEditing(null)}>Cancel</button>
        {editing === "new" && hiddenOnes.length > 0 && (
          <span className="cmd-hidden">or show again:{hiddenOnes.map((b) => (
            <button key={b.id} onClick={() => { saveChatButtons(buttons.map((x) => (x.id === b.id ? { ...x, hidden: false } : x))); setEditing(null); }}>{b.label}</button>
          ))}</span>
        )}
      </span>
    );
  return (
    <span className="agent-cmds">
      {shown.map((b) => (
        <span key={b.id} className="cmd-wrap"
          onContextMenu={b.kind === "prompt" ? (e) => { e.preventDefault(); openEditor(b); } : undefined}>
          {one(b)}
          <button className="cmd-x" title={b.kind === "prompt" ? "Remove this button (right-click the button to change it)" : "Hide this button (＋ shows it again)"}
            onClick={() => remove(b)}>×</button>
        </span>
      ))}
      <button className="cmd-add" title="Add your own button: a name and the prompt it sends" onClick={() => openEditor()}>＋</button>
    </span>
  );
  function one(b: ChatButton) {
        if (b.id === "explain" && b.kind === "prompt")
          return (
            <button key={b.id} className={`cmd-toggle ${explainOn ? "on" : ""}`} role="switch" aria-checked={explainOn}
              title={explainOn ? "On: every prompt you type asks for an easy-to-understand answer (click to turn off; right-click to change the wording)" : "Off: click so every prompt you type asks for an easy-to-understand answer, with a diagram, a table or an example when it helps"}
              onClick={() => { setExplainAlways(!explainOn); onNote(explainOn ? "Explain better is off" : "Explain better is on: your next prompts ask for easy-to-understand answers"); }}>
              <span className="cmd-check">{explainOn ? "☑" : "☐"}</span> {b.label}
            </button>
          );
        if (b.kind === "prompt")
          return (
            <button key={b.id} title={`Send: ${b.prompt}`} disabled={!b.prompt?.trim()}
              onClick={() => { send(b.prompt ?? ""); onNote(`sent: ${b.label}`); }}>{b.label}</button>
          );
        if (b.kind === "autocompact") {
          const label = (n: number) => (n >= 1_000_000 ? "1M" : `${n / 1000}k`);
          const pick = (n: number) => {
            setPicking(false);
            api.paneSend(a.paneId ?? a.id, `/autocompact ${n}`, a.hv).then(
              () => { setAutocompact(a.id, n); onNote(`auto-compact at ${label(n)}: it summarizes its conversation when the context reaches that`); },
              (e) => onNote(`/autocompact failed: ${e}`),
            );
          };
          const cur = autocompactOf(a.id);
          if (picking)
            return (
              <span key={b.id} className="ctx-pick">
                <span className="muted small">Auto-compact at:</span>
                {AUTOCOMPACT_SIZES.map((n) => (
                  <button key={n} className={n === cur ? "on" : ""} onClick={() => pick(n)}>{n === cur ? "✓ " : ""}{label(n)}</button>
                ))}
                <button onClick={() => setPicking(false)}>×</button>
              </span>
            );
          return (
            <button key={b.id} disabled={busy}
              title={busy ? "It is working: change it when it is idle" : "How full its context gets before it summarizes itself (/autocompact): 100k, 200k, 400k or 1M"}
              onClick={() => setPicking(true)}>{b.label}{cur ? ` · ${label(cur)}` : ""}</button>
          );
        }
        if (b.kind === "compact")
          return (
            <button key={b.id} disabled={busy} title={busy ? "It is working: compact when it is idle" : "Summarize its conversation to free context (/compact)"}
              onClick={() => run("/compact", "compacting its conversation…")}>{b.label}</button>
          );
        return (
          <button key={b.id} disabled={busy} className={armed ? "danger" : ""} title={busy ? "It is working: clear when it is idle" : "Start its conversation fresh (/clear): click twice"}
            onClick={() => { if (!armed) return setArmed(true); setArmed(false); run("/clear", "cleared: it starts fresh"); }}>
            {armed ? "Click again to clear" : b.label}
          </button>
        );
  }
}

/** ⚙ Settings → Chat buttons: show or hide each button under an agent's chat, rename it, reorder,
 *  and add your own: a name and the prompt it sends. */
function ChatButtonsCard() {
  const list = useChatButtons();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const set = (next: ChatButton[]) => saveChatButtons(next);
  const patch = (id: string, p: Partial<ChatButton>) => set(list.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
  };
  const add = () => {
    if (!name.trim() || !prompt.trim()) return;
    set([...list, { id: `p${Date.now().toString(36)}`, label: name.trim(), kind: "prompt", prompt: prompt.trim() }]);
    setName("");
    setPrompt("");
  };
  return (
    <div className="settings-card chat-buttons">
      <h2>💬 Chat buttons</h2>
      <p className="muted small">The buttons under an agent's chat, just above the message box. A prompt button sends its text to the agent like a message you typed. Compact, Clear and Auto-compact are Claude Code commands and only show on Claude agents.</p>
      {list.map((b, i) => (
        <div key={b.id} className="cb-row">
          <input type="checkbox" title={b.hidden ? "Hidden: tick to show it" : "Shown: untick to hide it"} checked={!b.hidden} onChange={(e) => patch(b.id, { hidden: !e.target.checked })} />
          <input className="cb-name" value={b.label} maxLength={40} onChange={(e) => patch(b.id, { label: e.target.value })} onBlur={(e) => !e.target.value.trim() && patch(b.id, { label: "Button" })} />
          {b.kind === "prompt" ? (
            <textarea className="cb-prompt" rows={2} value={b.prompt ?? ""} placeholder="The prompt it sends" onChange={(e) => patch(b.id, { prompt: e.target.value })} />
          ) : (
            <span className="cb-prompt muted small">/{b.kind} (Claude Code command)</span>
          )}
          <span className="cb-acts">
            <button title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button title="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button>
            {b.kind === "prompt" && <button className="x" title="Remove this button" onClick={() => set(list.filter((x) => x.id !== b.id))}>×</button>}
          </span>
        </div>
      ))}
      <h3 className="bg-own">Add a button</h3>
      <div className="cb-row">
        <input className="cb-name" value={name} maxLength={40} placeholder="Name, e.g. 🧪 Run tests" onChange={(e) => setName(e.target.value)} />
        <textarea className="cb-prompt" rows={2} value={prompt} placeholder="Prompt to send, e.g. Run the tests and tell me what fails." onChange={(e) => setPrompt(e.target.value)} />
        <span className="cb-acts"><button className="primary" disabled={!name.trim() || !prompt.trim()} onClick={add}>Add</button></span>
      </div>
      <div className="set-row">
        <span className="muted small">Back to Status, Compact, Clear, Explain better, File to wiki and Auto-compact.</span>
        <button onClick={() => resetChatButtons()}>Reset to defaults</button>
      </div>
    </div>
  );
}

// ---------- ChatGPT ----------

interface CgTurn {
  role: "user" | "assistant";
  text: string;
  at?: number;
  html?: string | null;
  error?: string;
}

interface CgChat {
  id: string;
  title: string;
  turns: CgTurn[];
  /** The first message starts a new ChatGPT conversation; later ones continue it. */
  started: boolean;
  model: string;
  effort: string;
  busy?: boolean;
  /** When this chat's current send began: chats wait in line for the one ChatGPT app. */
  since?: number;
}

const CG_STORE = "superapp.cgchats.v1";

function loadCgChats(): Record<string, CgChat> {
  try {
    const raw = JSON.parse(localStorage.getItem(CG_STORE) ?? "{}") as Record<string, CgChat>;
    for (const c of Object.values(raw)) c.busy = false;
    return raw;
  } catch {
    return {};
  }
}

function ChatGptHtml({ html }: { html: string }) {
  const clean = useMemo(() => {
    const frag = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true, svg: true },
      FORBID_TAGS: ["form", "input", "button", "textarea", "style"],
      RETURN_DOM_FRAGMENT: true,
    });
    // ChatGPT's stylesheet takes its placeholders out of the layout (hidden spacer boxes with
    // inline sizes, image-loading surfaces); without it they become large blank areas.
    frag.querySelectorAll("[data-d-image-loading]").forEach((e) => e.remove());
    // Recharts charts sit in a 0x0 box with visible overflow, sized by ChatGPT's stylesheet;
    // here that box would let the chart spill over the text below. Let the chart's own frame size it.
    frag.querySelectorAll<HTMLElement>("[style]").forEach((e) => {
      if (e.style.width === "0px" && e.style.height === "0px") {
        e.style.removeProperty("width");
        e.style.removeProperty("height");
        e.style.removeProperty("overflow");
      }
    });
    frag.querySelectorAll<HTMLElement>(".recharts-wrapper").forEach((e) => {
      e.style.maxWidth = "100%";
      e.style.margin = "12px auto";
    });
    frag.querySelectorAll('[aria-hidden="true"]').forEach((e) => {
      if (!(e.textContent ?? "").trim() && !e.querySelector("img, svg, canvas, video")) e.remove();
    });
    const box = document.createElement("div");
    box.appendChild(frag);
    return box.innerHTML;
  }, [html]);
  return (
    <div
      className="md cg-html"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (a) {
          e.preventDefault();
          api.openExternal(a.href).catch(() => {});
        }
      }}
      ref={(el) => {
        if (!el || el.dataset.logged) return;
        el.dataset.logged = "1";
        // Image load state goes to the UI log, to diagnose images that don't show.
        setTimeout(() => {
          const imgs = [...el.querySelectorAll("img")].map((i) => `${i.complete ? "ok" : "pending"} ${i.naturalWidth}x${i.naturalHeight} shown ${i.clientWidth}x${i.clientHeight} ${i.src.slice(0, 70)}`);
          if (imgs.length) api.uiLog(`chatgpt images: ${imgs.join(" | ")}`);
          const first = el.querySelector("img");
          const chain: string[] = [];
          for (let e: HTMLElement | null = first; e && e !== el && chain.length < 4; e = e.parentElement) {
            const cs = getComputedStyle(e);
            chain.push(`${e.tagName.toLowerCase()} display=${cs.display} w=${cs.width} h=${cs.height} maxw=${cs.maxWidth} attr-style=${(e.getAttribute("style") ?? "").length} applied-style=${e.style.cssText.length}`);
          }
          if (chain.length) api.uiLog(`chatgpt image chain: ${chain.join(" < ")}`);
          const blank = [...el.querySelectorAll<HTMLElement>("div, span")].filter(
            (e) => e.offsetHeight > 120 && !(e.innerText ?? "").trim() && !e.querySelector("img, svg, canvas, video, table"),
          );
          el.querySelectorAll<HTMLElement>(".recharts-wrapper").forEach((w) => {
            const ups: string[] = [];
            for (let e: HTMLElement | null = w; e && e !== el && ups.length < 5; e = e.parentElement) ups.push(`${e.offsetWidth}x${e.offsetHeight}`);
            api.uiLog(`chatgpt chart boxes (chart first, then parents): ${ups.join(" < ")}`);
          });
          api.uiLog(`chatgpt blank blocks over 120px:${blank.length}${blank.length ? " " + blank.slice(0, 3).map((e) => `${e.offsetWidth}x${e.offsetHeight}`).join(", ") : ""}`);
        }, 6000);
      }}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}

function ChatGptView({ c, update, onSend, onReread, waiting }: { c: CgChat; update: (f: (c: CgChat) => CgChat) => void; onSend: (t: string) => void; onReread: () => void; waiting: boolean }) {
  const lastAnswer = c.turns.map((t) => t.role).lastIndexOf("assistant");
  const [status, setStatus] = useState<{ text: string; detail?: string; ok?: boolean }>({ text: "checking the ChatGPT app…" });
  const { ref, onScroll } = useAutoScroll(c.turns);

  // A short status line; the driver's full error stays in the tooltip. Re-checked while idle,
  // since a check during a chat switch can fail for a moment.
  useEffect(() => {
    if (c.busy) return;
    const unavailable = (detail: string) => setStatus({ text: "ChatGPT app status unavailable right now", detail });
    const check = () =>
      api.chatgptStatus().then((s) => {
        if (s.code === 2) return setStatus({ text: "ChatGPT app not reachable (start it with the debug port; see README)", detail: s.stderr });
        if (s.code !== 0) return unavailable(s.stderr || s.stdout);
        let model = "";
        try {
          model = (JSON.parse(s.stdout) as { model?: string }).model ?? "";
        } catch {
          // plain-text status
        }
        setStatus({ text: `ChatGPT app connected${model ? ` · ${model}` : ""}`, ok: true });
      }, (e) => unavailable(String(e)));
    check();
    const t = setInterval(check, 30000);
    return () => clearInterval(t);
  }, [c.busy]);

  return (
    <div className="pane">
      <div className="toolbar">
        <BackButton />
        <input className="title-input" value={c.title} onChange={(e) => update((x) => ({ ...x, title: e.target.value }))} />
        <label>model <input placeholder="app default" value={c.model} disabled={c.started} onChange={(e) => update((x) => ({ ...x, model: e.target.value }))} /></label>
        <label>effort
          <select value={c.effort} disabled={c.started} onChange={(e) => update((x) => ({ ...x, effort: e.target.value }))}>
            <option value="">app default</option>
            <option value="instant">instant</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
          </select>
        </label>
        <span className={`cg-status small ${status.ok ? "ok" : ""}`} title={status.detail}>{c.busy ? "working in the ChatGPT app…" : status.text}</span>
      </div>
      <ColumnHandles />
      <div className="scroll" ref={ref} onScroll={onScroll}>
        {c.turns.length === 0 && (
          <div className="empty">
            <h2>ChatGPT</h2>
            <p className="muted">Each chat here is its own ChatGPT conversation. Chats take turns in the ChatGPT app: while one is answering, you can read or write in the others, and theirs wait in line. Model and effort apply to the first message.</p>
          </div>
        )}
        {c.turns.map((t, i) => (
          t.role === "user" ? (
            <div key={i} className="msg user"><div className="bubble"><Markdown text={t.text} /></div></div>
          ) : (
            <div key={i} className="msg assistant">
              <div className="who"><span className="avatar gpt">G</span><span>ChatGPT</span></div>
              <div className="body">
                {t.html ? <ChatGptHtml html={t.html} /> : <Markdown text={t.text} />}
                <MediaStrip refs={findMedia(t.text)} />
                {t.error && <div className="error">{t.error}</div>}
                {i === lastAnswer && c.started && !c.busy && (
                  <button className="link reread" title="Copy this answer again from the ChatGPT app (reopens this chat there)" onClick={onReread}>↻ re-read from ChatGPT</button>
                )}
              </div>
            </div>
          )
        ))}
        {c.busy && (
          <div className="msg assistant">
            <div className="who"><span className="avatar gpt">G</span><span>ChatGPT</span><span className="live">{waiting ? "waiting for the ChatGPT app" : "answering"}</span></div>
          </div>
        )}
      </div>
      <Composer onSend={onSend} busy={c.busy} placeholder="Enter your prompt here…" />
    </div>
  );
}

// ---------- hivey fleet page (left-menu section) ----------

const FLEET_VIEWS = [
  { v: "room", icon: "🛸", label: "Agents", hue: 265 },
  { v: "tasks", icon: "📋", label: "Tasks", hue: 38 },
  { v: "board", icon: "🗂️", label: "Board", hue: 200 },
  { v: "dash", icon: "🖥️", label: "Dashboards", hue: 220 },
  { v: "evolve", icon: "🔁", label: "Self-improve", hue: 300 },
];

/** The left menu's entries you can hide in ⚙ Settings → Menu (Settings itself always stays). */
const NAV_ITEMS = [...FLEET_VIEWS, { v: "showcase", icon: "✨", label: "Showcase", hue: 50 }];
const NAV_HIDDEN_KEY = "superapp.navHidden.v1";
const loadNavHidden = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(NAV_HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** The hivey fleet page's views, as a compact section of the left menu. */
function FleetSection({ active, hidden, onOpen }: { active?: string; hidden: string[]; onOpen: (v: string) => void }) {
  return (
    <>
      {FLEET_VIEWS.filter((f) => !hidden.includes(f.v)).map((f) => (
        <div key={f.v} className={`item nav ${active === f.v ? "active" : ""}`} onClick={() => onOpen(f.v)} title={`hivey ${f.label}`} style={{ "--h": f.hue } as CSSProperties}>
          <span className="nav-icon">{f.icon}</span><span className="item-title">{f.label}</span>
        </div>
      ))}
    </>
  );
}

function FleetView({ v, pick, n }: { v: string; pick?: string; n?: number }) {
  const [base, setBase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.fleetUrl().then(setBase, (e) => setError(String(e)));
  }, []);
  // ⌘R reloads the page (it then reads every terminal again); inside the page its own ⌘R does the same
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "r") return;
      e.preventDefault();
      setReloads((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const label = FLEET_VIEWS.find((f) => f.v === v)?.label ?? v;
  // Full view: the page drops its own header (embed=1); the left menu is the only menu.
  return (
    <div className="fleet-pane">
      {error && <div className="error" style={{ margin: 16 }}>{error}</div>}
      {!base && !error && <div className="muted small pad">starting the hivey fleet page…</div>}
      {base && (
        <>
          <BackButton floating />
          <iframe key={`${v}-${pick ?? ""}-${n ?? 0}-${reloads}`} className="fleet-frame" src={`${base}?view=${v}&embed=1${pick ? `&pick=${encodeURIComponent(pick)}` : ""}`} title={`hivey ${label}`} onLoad={() => api.uiLog(`fleet page loaded: ${v}`)} />
          <button className="fleet-open" title="Open this view in your browser" onClick={() => api.openExternal(`${base}?view=${v}`).catch(() => {})}>↗</button>
        </>
      )}
    </div>
  );
}

// ---------- showcase ----------

function ShowcaseView() {
  const [messages, setMessages] = useState<ReturnType<typeof showcase> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.demoDir().then((d) => setMessages(showcase(d)), (e) => setError(String(e)));
  }, []);
  return (
    <div className="pane">
      <div className="toolbar">
        <BackButton />
        <strong>✨ Showcase</strong>
        <span className="muted small">a sample chat with every kind of rich output · nothing here is sent anywhere</span>
      </div>
      <ColumnHandles />
      <div className="scroll">
        {error && <div className="error">{error}</div>}
        {messages && <Conversation messages={messages} />}
      </div>
    </div>
  );
}

// ---------- chat text size (Cmd + / Cmd - / Cmd 0) ----------

const ZOOM_KEY = "superapp.chatZoom.v1";
const ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];

/** Cmd+= / Cmd++ makes the chat text bigger, Cmd+- smaller, Cmd+0 resets; remembered between launches. */
function useChatZoom() {
  const [zoom, setZoom] = useState(() => {
    const z = Number(localStorage.getItem(ZOOM_KEY));
    return ZOOM_STEPS.includes(z) ? z : 1;
  });
  useEffect(() => {
    document.documentElement.style.setProperty("--chat-zoom", String(zoom));
    localStorage.setItem(ZOOM_KEY, String(zoom));
  }, [zoom]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const step = (d: number) => setZoom((z) => ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.indexOf(z) + d))] ?? 1);
      if (e.key === "=" || e.key === "+") step(1);
      else if (e.key === "-" || e.key === "_") step(-1);
      else if (e.key === "0") setZoom(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

// ---------- named hivey sessions the app reads (agents opened from the fleet) ----------

const HV_SESSIONS_KEY = "superapp.hiveySessions.v1";
const HV_SESSION = /^[\w-]{1,64}$/;
function loadHvSessions(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HV_SESSIONS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && HV_SESSION.test(s) && s !== "default") : [];
  } catch {
    return [];
  }
}

// ---------- chat column width (drag its edges; double-click resets) ----------

const WIDTH_KEY = "superapp.chatWidth.v1";
const DEFAULT_WIDTH = 920;
function savedWidth() {
  const w = Number(localStorage.getItem(WIDTH_KEY));
  return w >= 420 && w <= 4000 ? w : DEFAULT_WIDTH;
}
document.documentElement.style.setProperty("--chat-w", `${savedWidth()}px`);

/** Handles on both edges of the message column: drag to widen or narrow it, double-click for the default. */
function ColumnHandles() {
  const grab = (e: React.PointerEvent) => {
    const pane = (e.currentTarget as HTMLElement).parentElement;
    if (!pane) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-chat");
    const r = pane.getBoundingClientRect();
    const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue("--chat-zoom")) || 1;
    let w = savedWidth();
    const move = (ev: PointerEvent) => {
      // The column is centered: its width is twice the distance from the middle (in unzoomed pixels).
      w = Math.round(Math.max(420, Math.min(4000, (2 * Math.abs(ev.clientX - (r.left + r.width / 2))) / zoom)));
      document.documentElement.style.setProperty("--chat-w", `${w}px`);
    };
    const up = () => {
      localStorage.setItem(WIDTH_KEY, String(w));
      document.body.classList.remove("resizing-chat");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const reset = () => {
    localStorage.setItem(WIDTH_KEY, String(DEFAULT_WIDTH));
    document.documentElement.style.setProperty("--chat-w", `${DEFAULT_WIDTH}px`);
  };
  return (
    <>
      <div className="col-handle left" onPointerDown={grab} onDoubleClick={reset} title="Drag to make the chat wider or narrower · double-click to reset" />
      <div className="col-handle right" onPointerDown={grab} onDoubleClick={reset} title="Drag to make the chat wider or narrower · double-click to reset" />
    </>
  );
}

// ---------- chat background (the hivey Tasks room wallpapers, public/rooms/<id>.jpg) ----------

const BG_KEY = "superapp.chatBg.v1";
/** id, label, accent colour (r g b) for the glass cards; "plain" is the old flat look. */
const BACKGROUNDS: [string, string, string][] = [
  ["plain", "⬛ Plain", "245 184 61"], ["beach", "🏝 Beach", "45 212 191"], ["space", "🪐 Space", "167 139 250"],
  ["craft", "🚀 Spacecraft", "56 189 248"], ["nature", "🌲 Nature", "134 239 172"], ["office", "🏢 Office", "251 191 36"],
  ["newyork", "🗽 New York", "96 165 250"], ["sea", "🌊 Sea", "251 146 60"], ["singularity", "🕳 Singularity", "251 146 60"],
  ["deepspace", "🌌 Deep space", "129 140 248"],
];

/** Backgrounds you added (⚙ Settings → Backgrounds), served by the fleet page: id, name, picture address. */
let CUSTOM_BG: { id: string; name: string; url: string }[] = [];
/** Every background a picker offers: the built-in ones, then yours. */
const allBackgrounds = (): [string, string, string][] => [...BACKGROUNDS, ...CUSTOM_BG.map((b) => [b.id, `🖼 ${b.name}`, "245 184 61"] as [string, string, string])];
/** Where a background's picture is. */
const bgUrl = (id: string) => CUSTOM_BG.find((b) => b.id === id)?.url ?? `/rooms/${id}.jpg`;
/** Takes the fleet server's list of your backgrounds (its addresses are relative to the fleet page). */
async function setCustomBackgrounds(list: { id: string; name: string; url: string }[] | undefined) {
  const base = await api.fleetUrl().catch(() => "");
  CUSTOM_BG = (list ?? []).map((b) => ({ ...b, url: base + b.url }));
}

/** Each page keeps its own background (picked top right of it): the chats, Showcase and Settings; and the
 * menu's (picked in Settings). The old single chat background is where the pages start. */
type PageKey = "chat" | "showcase" | "settings" | "menu";
const PAGE_BG_KEY = "superapp.pageBg.v1";
function usePageBackgrounds() {
  const [map, setMap] = useState<Record<PageKey, string>>(() => {
    const old = localStorage.getItem(BG_KEY);
    const start = BACKGROUNDS.some((b) => b[0] === old) ? (old as string) : "beach";
    let saved: Partial<Record<PageKey, string>> = {};
    try {
      saved = JSON.parse(localStorage.getItem(PAGE_BG_KEY) ?? "{}");
    } catch { /* first launch */ }
    const ok = (v?: string) => (v && (BACKGROUNDS.some((b) => b[0] === v) || v.startsWith("c-")) ? v : undefined);
    return { chat: ok(saved.chat) ?? start, showcase: ok(saved.showcase) ?? start, settings: ok(saved.settings) ?? start, menu: ok(saved.menu) ?? "plain" };
  });
  useEffect(() => localStorage.setItem(PAGE_BG_KEY, JSON.stringify(map)), [map]);
  const set = (k: PageKey, v: string) => setMap((m) => ({ ...m, [k]: v }));
  const of = (k: PageKey) => allBackgrounds().find((b) => b[0] === map[k]) ?? BACKGROUNDS[0];
  return { map, set, of };
}

/** The menu's own picture (Settings → Menu background) under its frosted glass, or nothing for Plain. */
function menuBgStyle(id: string | undefined): CSSProperties {
  if (!id || id === "plain") return {};
  return { backgroundImage: `linear-gradient(rgba(12,15,24,.62), rgba(12,15,24,.82)), url('${bgUrl(id)}')`, backgroundSize: "cover", backgroundPosition: "center" };
}

// ---------- the menu: a floating card you drag by its title and fold into a pill ----------

const MENU_KEY = "superapp.menu.v1";
interface MenuPos { x: number; y: number; folded: boolean }

function useFloatingMenu() {
  const [m, setM] = useState<MenuPos>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(MENU_KEY) ?? "");
      if (typeof v.x === "number" && typeof v.y === "number") return { x: v.x, y: v.y, folded: !!v.folded };
    } catch { /* first launch */ }
    return { x: 14, y: 14, folded: false };
  });
  useEffect(() => localStorage.setItem(MENU_KEY, JSON.stringify(m)), [m]);
  const card = useRef<HTMLElement>(null);
  // Keep the card on screen (the window may have shrunk since it was placed).
  const clamp = useCallback((x: number, y: number) => {
    const r = card.current?.getBoundingClientRect();
    const w = r?.width ?? 260, h = Math.min(r?.height ?? 200, 120);
    return { x: Math.max(0, Math.min(window.innerWidth - w, x)), y: Math.max(0, Math.min(window.innerHeight - h, y)) };
  }, []);
  useEffect(() => {
    const fit = () => setM((v) => ({ ...v, ...clamp(v.x, v.y) }));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [clamp, m.folded]);
  const onGrab = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const start = { px: e.clientX, py: e.clientY, x: m.x, y: m.y };
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging"); // iframes would swallow the pointer otherwise
    const move = (ev: PointerEvent) => setM((v) => ({ ...v, ...clamp(start.x + ev.clientX - start.px, start.y + ev.clientY - start.py) }));
    const up = () => {
      document.body.classList.remove("dragging");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const toggle = () => setM((v) => ({ ...v, folded: !v.folded }));
  return { m, card, onGrab, toggle };
}

// ---------- settings: version and updates ----------

const FLEET_TRACKS: [string, string][] = [
  ["random", "new each time"], ["1", "cosmic ambient"], ["2", "cosmic ambient II"], ["3", "dark techno"], ["4", "synthwave cruise"],
  ["5", "glitch downtempo"], ["6", "cinematic drones"], ["7", "lo-fi stars"], ["8", "berlin sequencer"], ["9", "deep house orbit"], ["10", "liquid drum & bass"],
];
const FLEET_EVERY: [string, string][] = [["minute", "every 10 seconds"], ["5min", "every 5 min"], ["15min", "every 15 min"], ["1h", "every hour"], ["reload", "on reload only"]];

/** The fleet page's own settings (its header ⚙, hidden inside the app) and the terminal colour. */
function FleetSettingsCards({ onDetailsMode }: { onDetailsMode: (m: string) => void }) {
  const [cur, setCur] = useState<Partial<FleetSettings> | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api.fleetSettings().then(setCur, (e) => setNote(`The fleet server is not answering: ${e}`));
  }, []);
  const set = (patch: Partial<FleetSettings>) => {
    setCur((c) => ({ ...c, ...patch }));
    api.fleetSettings(patch).then(
      (j) => {
        setCur(j);
        if (j.details_mode) onDetailsMode(j.details_mode);
        setNote(j.error ?? "Saved.");
      },
      (e) => setNote(String(e)),
    );
  };
  const row = (label: string, key: "details_mode" | "every" | "track" | "space" | "room_theme", opts: [string, string][], fallback: string) => (
    <label className="set-row">
      <span>{label}</span>
      <select value={cur?.[key] ?? fallback} disabled={!cur} onChange={(e) => set({ [key]: e.target.value })}>
        {opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </label>
  );
  return (
    <>
      <div className="settings-card">
        <h2>🛸 hivey fleet</h2>
        <p className="muted small">Agents, Tasks, Board and the other hivey views. Saved for every browser too. Each view's backdrop is picked at the top of that view.</p>
        {row("ⓘ Details panel", "details_mode", [["overlay", "over the page"], ["docked", "docked beside the page"], ["chat", "beside the agent's chat"], ["window", "its own window (movable)"]], "overlay")}
        {row("🎵 Music", "track", FLEET_TRACKS, "random")}
        {row("⏱ Updates", "every", FLEET_EVERY, "minute")}
      </div>
      <div className="settings-card">
        <h2>🖥️ Agent terminals</h2>
        <p className="muted small">What 🖥️ Terminal on an agent's card opens (hivey on the agent's own pane, in the window already showing its session or a new one; or only that agent in a new window), and the Terminal profile its window uses, from the profiles installed in Terminal. Windows already open change too.</p>
        <label className="set-row">
          <span>Opens</span>
          <select value={cur?.term_open_mode ?? "hivey"} disabled={!cur} onChange={(e) => set({ term_open_mode: e.target.value })}>
            <option value="hivey">hivey (its session), on the agent's pane</option>
            <option value="attach">only the agent, in a new window</option>
          </select>
        </label>
        <label className="set-row">
          <span>Profile</span>
          <select value={cur?.term_mode ?? "auto"} disabled={!cur} onChange={(e) => set({ term_mode: e.target.value })}>
            <option value="auto">its own profile (a different one each)</option>
            <option value="default">the terminal's own</option>
            {(cur?.term_profiles_list ?? []).map((p) => <option key={p} value={p}>all in {p}</option>)}
          </select>
        </label>
        <div className="term-agents">
          {(cur?.term_agents ?? []).map((a) => (
            <div key={a.name} className="set-row agent-row">
              <span>{a.name}</span>
              <select value={a.open_own} title="What its 🖥️ Terminal opens" onChange={(e) => set({ term_open: { agent: a.name, how: e.target.value } })}>
                <option value="">{a.open === "hivey" ? "as set: hivey" : "as set: only it"}</option>
                <option value="attach">only it, new window</option>
                <option value="hivey">hivey, on it</option>
              </select>
              <select value={a.own} title="Its Terminal profile" onChange={(e) => set({ term_profile: { agent: a.name, profile: e.target.value } })}>
                <option value="">{a.profile ? `auto: ${a.profile}` : "the terminal's own"}</option>
                {(cur?.term_profiles_list ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
          ))}
          {cur && !(cur.term_agents ?? []).length && <p className="muted small">No hivey agents yet.</p>}
        </div>
      </div>
      {note && <p className="muted small set-note">{note}</p>}
    </>
  );
}

/** ⚙ Settings → Pet: the desktop pet that rides along with hivey (or none). */
function PetCard() {
  const [list, setList] = useState<{ current: string | null; pets: { id: string; name: string; about: string }[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api.petList().then(setList, (e) => setNote(String(e)));
  }, []);
  const choose = (id: string | null) => {
    setBusy(id ?? "off");
    setNote(id ? "Switching… the first time a pet is built, about a minute." : null);
    api.petUse(id).then(
      () => {
        setList((l) => (l ? { ...l, current: id } : l));
        setNote(id ? "Done: it's on your desktop." : "The pet is off.");
      },
      (e) => setNote(String(e)),
    ).finally(() => setBusy(null));
  };
  const pets = [...(list?.pets ?? []).map((p) => ({ ...p, icon: p.id === "hivey-h" ? "🟩" : p.id === "hivey-dot" ? "⚫" : p.id === "hivey-prompt" ? "💻" : "🐾" })),
    { id: "", name: "No pet", about: "nothing on the desktop", icon: "🚫" }];
  return (
    <div className="settings-card">
      <h2>🐾 Pet</h2>
      <p className="muted small">A little hivey that lives on your desktop and reacts to your agents. Right-click it to switch or turn it off too.</p>
      <div className="pet-grid">
        {list && pets.map((p) => {
          const on = (list.current ?? "") === p.id;
          return (
            <button key={p.id || "none"} className={`pet ${on ? "on" : ""}`} disabled={!!busy} onClick={() => !on && choose(p.id || null)}>
              <span className="pet-icon">{busy === (p.id || "off") ? "⏳" : p.icon}</span>
              <b>{p.name}</b>
              <span className="muted small">{p.about}</span>
            </button>
          );
        })}
        {!list && !note && <p className="muted small">Loading the pets…</p>}
      </div>
      {note && <p className="muted small">{note}</p>}
    </div>
  );
}

/** ⚙ Settings → Backgrounds: add your own images or GIFs with a name, or remove them. */
function BackgroundsCard({ menuBg, setMenuBg, onChange }: { menuBg: string; setMenuBg: (b: string) => void; onChange: (list?: { id: string; name: string; url: string }[]) => void }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const add = async () => {
    if (!file || !name.trim()) return;
    if (file.size > 25 * 1024 * 1024) return setNote("That file is over 25 MB.");
    setBusy(true);
    setNote(null);
    try {
      const data = await new Promise<string>((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(",", 2)[1] ?? "");
        r.onerror = () => fail(r.error);
        r.readAsDataURL(file);
      });
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      const j = await api.fleetSettings({ add_background: { name: name.trim(), ext, data } });
      if (j.error) setNote(j.error);
      else {
        onChange(j.custom_backgrounds);
        setNote(`Added “${name.trim()}”: it's in every background picker now.`);
        setName("");
        setFile(null);
        if (fileRef.current) fileRef.current.value = "";
      }
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = (id: string) =>
    api.fleetSettings({ remove_background: id }).then((j) => onChange(j.custom_backgrounds), (e) => setNote(String(e)));
  return (
    <div className="settings-card">
      <h2>🖼 Backgrounds</h2>
      <label className="set-row">
        <span>Menu background</span>
        <select value={menuBg} onChange={(e) => setMenuBg(e.target.value)}>
          {allBackgrounds().map(([k, label]) => <option key={k} value={k}>{k === "plain" ? "⬛ Plain (the moving glow only)" : label}</option>)}
        </select>
      </label>
      <div className="set-row"><span>Page backgrounds</span><span className="muted">picked at the top right of each page</span></div>
      <h3 className="bg-own">Add your own</h3>
      <p className="muted small">Images or animated GIFs. They join the built-in ones in every background picker: the menu above and each page's (Agents, Tasks, Board, List, Dashboards and the chats).</p>
      <div className="bg-grid">
        {CUSTOM_BG.map((b) => (
          <div key={b.id} className="bg-tile" style={{ backgroundImage: `url('${b.url}')` }}>
            <span>{b.name}</span>
            <button className="x" title="Remove this background" onClick={() => remove(b.id)}>×</button>
          </div>
        ))}
        {!CUSTOM_BG.length && <p className="muted small">None added yet.</p>}
      </div>
      <div className="bg-add">
        <input placeholder="Name, e.g. Tokyo night" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <input ref={fileRef} type="file" accept=".jpg,.jpeg,.png,.gif,.webp,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button className="primary" disabled={busy || !file || !name.trim()} onClick={add}>{busy ? "Adding…" : "Add"}</button>
      </div>
      {note && <p className="muted small">{note}</p>}
    </div>
  );
}

function SettingsView({ menuBg, setMenuBg, onDetailsMode, onBackgrounds, navHidden, setNavHidden, favs }: { menuBg: string; setMenuBg: (b: string) => void; onDetailsMode: (m: string) => void; onBackgrounds: (list?: { id: string; name: string; url: string }[]) => void; navHidden: string[]; setNavHidden: (h: string[]) => void; favs: FavBarSettings }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "running" | "done" | "failed">("idle");
  const logRef = useRef<HTMLPreElement>(null);

  const loadInfo = useCallback(() => api.appInfo().then(setInfo, (e) => setErr(String(e))), []);
  const runCheck = useCallback(() => {
    setChecking(true);
    setErr(null);
    api.checkUpdate().then(setCheck, (e) => setErr(`Could not check: ${e}`)).finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    loadInfo();
    runCheck();
  }, [loadInfo, runCheck]);
  useEffect(() => {
    const un = onUpdate(
      (l) => setLog((x) => [...x.slice(-400), l]),
      (code) => {
        setState(code === 0 ? "done" : "failed");
        loadInfo();
        runCheck();
      },
    );
    return () => {
      un.then((fns) => fns.forEach((f) => f()));
    };
  }, [loadInfo, runCheck]);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  const update = () => {
    setLog([]);
    setState("running");
    api.runUpdate().catch((e) => {
      setLog([String(e)]);
      setState("failed");
    });
  };
  // A newer app was installed when its version differs from this window's.
  const newApp = state === "done" && log.some((l) => l.includes("hivey app") && l.includes("installed"));
  const upToDate = check && check.behind === 0;

  return (
    <div className="pane">
      <div className="toolbar"><BackButton /><strong>⚙ Settings</strong></div>
      <div className="scroll">
        <div className="settings-card">
          <h2>Version</h2>
          <div className="kv"><span>hivey app</span><b>{info ? info.app_version : "…"}</b></div>
          <div className="kv"><span>hivey</span><b>{info ? `${info.hivey || "not found"}${info.commit ? ` (${info.commit})` : ""}` : "…"}</b></div>
          <div className="kv"><span>latest</span><b>{check ? `${check.latest} (${check.latest_commit})` : checking ? "checking…" : "—"}</b></div>
          {info && !info.installed && (
            <p className="muted small">This window isn't the installed app. After an update, Restart opens ~/Applications/hivey.app.</p>
          )}
          <div className="update-row">
            {state === "running" ? (
              <span className="live">updating… (hivey, its skills and this app; a few minutes)</span>
            ) : upToDate && state !== "failed" ? (
              <span className="ok-text">✓ hivey is up to date</span>
            ) : check ? (
              <span className="accent-text">{check.behind} new update{check.behind === 1 ? "" : "s"} available</span>
            ) : null}
            <span className="grow" />
            <button onClick={runCheck} disabled={checking || state === "running"}>{checking ? "Checking…" : "Check for updates"}</button>
            <button className="primary" onClick={update} disabled={state === "running"}>{upToDate ? "Reinstall / rebuild" : "Update now"}</button>
          </div>
          {err && <div className="error">{err}</div>}
          {state === "done" && (
            <div className="update-done">
              <span>✓ Updated.{newApp ? " A new hivey app is installed: restart to use it." : ""}</span>
              <button className="primary" onClick={() => api.restartApp()}>Restart hivey app</button>
            </div>
          )}
          {state === "failed" && <div className="error">The update stopped. Its output is below.</div>}
          {log.length > 0 && <pre ref={logRef} className="update-log">{log.join("\n")}</pre>}
        </div>
        <div className="settings-card">
          <h2>🎨 Look</h2>
          <div className="set-row"><span>Chat text size</span><span className="muted">⌘ + bigger · ⌘ − smaller · ⌘ 0 reset</span></div>
          <PromptColorRow />
        </div>
        <MenuItemsCard hidden={navHidden} setHidden={setNavHidden} />
        <UsageBarCard />
        <FavoritesBarCard {...favs} />
        <ClaudeChatsCard />
        <ChatButtonsCard />
        <BackgroundsCard menuBg={menuBg} setMenuBg={setMenuBg} onChange={onBackgrounds} />
        <PetCard />
        <FleetSettingsCards onDetailsMode={onDetailsMode} />
      </div>
    </div>
  );
}

// hivey: ⚙ Settings → Look → Your prompts: the colour of what you typed in a chat
function PromptColorRow() {
  const [c, setC] = useState(loadPromptColor);
  const pick = (v: string) => { setC(v); savePromptColor(v); };
  return (
    <div className="set-row">
      <span>Your prompts' colour</span>
      <span className="prompt-colors">
        {PROMPT_COLORS.map(([name, hex]) => (
          <button key={hex} title={name} className={c.toLowerCase() === hex ? "on" : ""} style={{ background: hex }} onClick={() => pick(hex)} />
        ))}
        <input type="color" title="Any colour" value={c || "#22c55e"} onChange={(e) => pick(e.target.value)} />
        <button className={`off ${c ? "" : "on"}`} title="The theme's own look, no colour" onClick={() => pick("")}>Off</button>
      </span>
    </div>
  );
}

// hivey: ⚙ Settings → Claude Code usage (the bar at the top of the menu)
function UsageBarCard() {
  const [on, setOn] = useState(loadUsageBar);
  const set = (v: boolean) => {
    setOn(v);
    localStorage.setItem(USAGE_BAR_KEY, v ? "1" : "0");
    window.dispatchEvent(new Event("hivey-usage-bar"));  // this window's menu (the popped-out one hears "storage")
  };
  return (
    <div className="settings-card">
      <h2>📊 Claude Code usage</h2>
      <p className="muted small">How much of your Claude plan is left, at the top of the menu: the 5-hour and weekly limits, green, yellow under 30% left, red under 10%. The numbers come from the Claude Code status line after each response (ai-quota's statusline-quota.sh), the same as /usage.</p>
      <label className="set-row">
        <span>Show the usage bar</span>
        <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      </label>
    </div>
  );
}

// hivey: ⚙ Settings → Favorites bar
interface FavBarSettings { out: boolean; setOut: (on: boolean) => void; tasksOut: boolean; setTasksOut: (on: boolean) => void; click: FavClick; setClick: (c: FavClick) => void }
function FavoritesBarCard({ out, setOut, tasksOut, setTasksOut, click, setClick }: FavBarSettings) {
  return (
    <div className="settings-card">
      <h2>⭐ Favorites bar</h2>
      <p className="muted small">The agents you starred (☆ on their cards in Agents) in a thin bar of their own, above every window, so you can switch between today's agents. Move it by its top edge.</p>
      <label className="set-row">
        <span>Show the Favorites bar</span>
        <input type="checkbox" checked={out} onChange={(e) => setOut(e.target.checked)} />
      </label>
      <label className="set-row">
        <span>Show the 📋 Tasks bar (what each favorite is on)</span>
        <input type="checkbox" checked={tasksOut} onChange={(e) => setTasksOut(e.target.checked)} />
      </label>
      <label className="set-row">
        <span>Clicking an agent opens</span>
        <select value={click} onChange={(e) => setClick(e.target.value as FavClick)}>
          {FAV_CLICKS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <div className="set-row"><span className="muted small">⧉ on the Favorites panel in Agents or Tasks opens its bar. ⓘ beside an agent's star opens its Details (latest reports, wiki, log); 📊 opens its newest report, bright with a dot until you read it. Hover an agent for 💬 🖥️ 🃏 to open it another way once (🃏 in the Tasks bar shows its card in Tasks). An agent that is stopped or not running opens its card, where you can start it.</span></div>
    </div>
  );
}

/** ⚙ Settings → Menu: which entries the left menu shows (all by default; Settings always). */
function MenuItemsCard({ hidden, setHidden }: { hidden: string[]; setHidden: (h: string[]) => void }) {
  const toggle = (v: string, on: boolean) => setHidden(on ? hidden.filter((x) => x !== v) : [...hidden, v]);
  return (
    <div className="settings-card">
      <h2>🧭 Menu</h2>
      <p className="muted small">What the left menu shows. Settings is always there.</p>
      {NAV_ITEMS.map((n) => (
        <label key={n.v} className="set-row">
          <span>{n.icon} {n.label}</span>
          <input type="checkbox" checked={!hidden.includes(n.v)} onChange={(e) => toggle(n.v, e.target.checked)} />
        </label>
      ))}
    </div>
  );
}

/** ⚙ Settings → Claude chats: the folder new Claude chats start in (each chat can still change it at the top). */
function ClaudeChatsCard() {
  const [cwd, setCwd] = useState(() => localStorage.getItem(DEFAULT_CWD_KEY) ?? DEFAULT_CWD);
  const [perms, setPerms] = useState(defaultPerms);
  const save = (v: string) => {
    setCwd(v);
    localStorage.setItem(DEFAULT_CWD_KEY, v.trim() || DEFAULT_CWD);
  };
  return (
    <div className="settings-card">
      <h2>✳️ Claude chats</h2>
      <label className="set-row">
        <span>Default folder for new chats</span>
        <input value={cwd} spellCheck={false} placeholder={DEFAULT_CWD} onChange={(e) => save(e.target.value)} onBlur={() => !cwd.trim() && setCwd(DEFAULT_CWD)} />
      </label>
      <label className="set-row">
        <span>Default permissions</span>
        <select value={perms} onChange={(e) => { setPerms(e.target.value); localStorage.setItem(DEFAULT_PERMS_KEY, e.target.value); }}>
          {PERMISSION_MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <div className="set-row"><span className="muted small">New chats start like a hivey agent: in this folder, with these permissions and Claude in Chrome on. Each chat can change them at its top.</span></div>
    </div>
  );
}

// ---------- the menu's contents (in the app, or popped out into its own window) ----------

const MENU_OUT_KEY = "superapp.menuOut.v1";
export interface MenuData {
  claude: { id: string; title: string; busy: boolean; active: boolean }[];
  cg: { id: string; title: string; busy: boolean; queued: boolean; active: boolean }[];
  view: string | null;
  fleet?: string;
  bg: string;
  menuBg: string;
  /** menu entries hidden in ⚙ Settings → Menu */
  hidden?: string[];
}
export type MenuAction =
  | { type: "claude" | "chatgpt" | "remove-claude" | "remove-chatgpt"; id: string }
  | { type: "new-claude" | "new-chatgpt" | "new-agent" | "showcase" | "settings" | "dock" }
  | { type: "fleet"; v: string }
  | { type: "bg"; bg: string };

function MenuBody({ data, act }: { data: MenuData; act: (a: MenuAction) => void }) {
  const [choosing, setChoosing] = useState(false); // the "new chat" picker: Claude Code or ChatGPT
  const anyChat = data.claude.length + data.cg.length > 0;  // no open chat: no "Chats" title or hint, only the buttons
  return (
    <>
      <UsageBar />
      <div className="section">
        <div className="section-head">{anyChat ? "Chats" : <span />}
          <span className="head-pills">
            <button className="new-pill" onClick={() => { setChoosing(false); act({ type: "new-agent" }); }} title="Create a hivey agent: a chat asks what it is for, then builds and launches it">＋ New agent</button>
            <button className="new-pill" onClick={() => setChoosing((x) => !x)}>{choosing ? "cancel" : "＋ New chat"}</button>
          </span>
        </div>
        {choosing && (
          <div className="new-chat">
            <button onClick={() => { setChoosing(false); act({ type: "new-claude" }); }}><span>✳️</span>Claude Code</button>
            <button onClick={() => { setChoosing(false); act({ type: "new-chatgpt" }); }}><span>💬</span>ChatGPT</button>
          </div>
        )}
        {/* Every chat is on the hivey Agents and Tasks walls; here only the open or working ones. */}
        {anyChat && <div className="muted small menu-hint">All chats are in hivey Agents and Tasks</div>}
        {data.claude.map((c) => (
          <div key={c.id} className={`item ${c.active ? "active" : ""}`} onClick={() => act({ type: "claude", id: c.id })}>
            <span className={`dot ${c.busy ? "working" : ""}`} />
            <span className="item-kind">✳️</span>
            <span className="item-title">{c.title}</span>
            <button className="x" title="delete chat" onClick={(e) => { e.stopPropagation(); act({ type: "remove-claude", id: c.id }); }}>×</button>
          </div>
        ))}
        {data.cg.map((c) => (
          <div key={c.id} className={`item ${c.active ? "active" : ""}`} onClick={() => act({ type: "chatgpt", id: c.id })}>
            <span className={`dot ${c.busy ? (c.queued ? "queued" : "working") : ""}`} />
            <span className="item-kind">💬</span>
            <span className="item-title">{c.title}</span>
            <button className="x" title="delete chat" onClick={(e) => { e.stopPropagation(); act({ type: "remove-chatgpt", id: c.id }); }}>×</button>
          </div>
        ))}
      </div>
      <div className="nav-rows">
        {/* one list, every entry an app icon and its name: the hivey views, then Showcase and Settings */}
        <FleetSection active={data.fleet} hidden={data.hidden ?? []} onOpen={(v) => act({ type: "fleet", v })} />
        {!data.hidden?.includes("showcase") && (
          <div className={`item nav ${data.view === "showcase" ? "active" : ""}`} onClick={() => act({ type: "showcase" })} style={{ "--h": 50 } as CSSProperties}>
            <span className="nav-icon">✨</span><span className="item-title">Showcase</span>
          </div>
        )}
        <div className={`item nav ${data.view === "settings" ? "active" : ""}`} onClick={() => act({ type: "settings" })} style={{ "--h": 215 } as CSSProperties}>
          <span className="nav-icon">⚙️</span><span className="item-title">Settings</span>
        </div>
      </div>
    </>
  );
}

/** The menu in its own window (index.html?menu=1): it shows what the app sends and sends clicks back. */
export function MenuWindowApp() {
  const [state, setState] = useState<{ data: MenuData; acc: string } | null>(null);
  useEffect(() => {
    const un = listen<{ data: MenuData; acc: string }>("menu-state", (e) => setState(e.payload));
    un.then(() => emitTo("main", "menu-ready", null).catch(() => {}));
    return () => {
      un.then((f) => f());
    };
  }, []);
  const act = (a: MenuAction) => emitTo("main", "menu-action", a).catch(() => {});
  // The title row moves the window too (besides the title bar above it). The window follows the
  // pointer itself: macOS's own window drag (startDragging) silently did nothing here.
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const win = getCurrentWindow();
    const sx = e.screenX, sy = e.screenY;
    let start: { x: number; y: number; k: number } | null = null;
    let next: { x: number; y: number } | null = null;
    let busy = false;
    const flush = () => {
      if (!start || !next || busy) return;
      const p = new PhysicalPosition(Math.round(start.x + next.x * start.k), Math.round(start.y + next.y * start.k));
      next = null;
      busy = true;
      win.setPosition(p).catch((err) => api.uiLog(`menu drag: ${err}`)).finally(() => { busy = false; flush(); });
    };
    Promise.all([win.outerPosition(), win.scaleFactor()]).then(([pos, k]) => { start = { x: pos.x, y: pos.y, k }; flush(); });
    const move = (m: PointerEvent) => { next = { x: m.screenX - sx, y: m.screenY - sy }; flush(); };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div className="menu-window" style={{ "--acc": state?.acc ?? "245 184 61" } as CSSProperties}>
      <aside className="sidebar" style={menuBgStyle(state?.data.menuBg)}>
        <div className="brand" onPointerDown={drag}>
          <span className="logo"><svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="9" fill="#9befc8" /><path d="M10 9h7v9h6V9h7v23h-7V22h-6v10h-7z" fill="#122319" /></svg></span><span className="brand-name">hivey</span>
          <button className="fold" onClick={() => act({ type: "dock" })} title="Put the menu back inside the app">⇲</button>
        </div>
        {state ? <MenuBody data={state.data} act={act} /> : <div className="muted small pad">connecting to the hivey app…</div>}
      </aside>
    </div>
  );
}

// ---------- app ----------

export default function App() {
  const [chats, setChats] = useState<Record<string, ClaudeChat>>(loadChats);
  const [view, setView] = useState<View | null>(null);
  // The pages opened before this one, for ← Back (⌘← / ⌘[). Going back doesn't add to it.
  const history = useRef<View[]>([]);
  const prevView = useRef<View | null>(null);
  const goingBack = useRef(false);
  const [historyLen, setHistoryLen] = useState(0);
  useEffect(() => {
    const p = prevView.current;
    prevView.current = view;
    if (goingBack.current) {
      goingBack.current = false;
      return;
    }
    if (p && JSON.stringify(p) !== JSON.stringify(view)) {
      history.current = [...history.current.slice(-49), p];
      setHistoryLen(history.current.length);
    }
  }, [view]);
  const [swarms, setSwarms] = useState<Swarm[]>([]);
  const [panes, setPanes] = useState<Pane[]>([]);
  // named hivey sessions whose agents you opened from the fleet: their chats are read through that session
  const [extra, setExtra] = useState<Record<string, { panes: Pane[]; swarms: Swarm[] }>>({});
  const hvSessions = useRef<string[]>(loadHvSessions());
  const [hiveyError, setHiveyError] = useState<string | null>(null);
  const [cgChats, setCgChats] = useState<Record<string, CgChat>>(loadCgChats);
  useChatZoom();
  const pages = usePageBackgrounds();
  const pageKey: PageKey = view?.type === "showcase" ? "showcase" : view?.type === "settings" ? "settings" : "chat";
  const bg = pages.of(pageKey);
  const setBg = (v: string) => pages.set(pageKey, v);
  const menu = useFloatingMenu();
  const [detailsMode, setDetailsMode] = useState("overlay"); // where ⓘ Details opens (fleet settings)
  const [, setBgTick] = useState(0); // your added backgrounds arrived or changed
  const onBackgrounds = useCallback((list?: { id: string; name: string; url: string }[]) => {
    setCustomBackgrounds(list).then(() => setBgTick((n) => n + 1));
  }, []);
  useEffect(() => {
    api.fleetSettings().then((j) => {
      setDetailsMode(j.details_mode ?? "overlay");
      onBackgrounds(j.custom_backgrounds);
    }, () => {});
  }, [onBackgrounds]);
  const [navHidden, setNavHidden] = useState(loadNavHidden); // ⚙ Settings → Menu
  useEffect(() => localStorage.setItem(NAV_HIDDEN_KEY, JSON.stringify(navHidden)), [navHidden]);
  const [menuOut, setMenuOut] = useState(() => localStorage.getItem(MENU_OUT_KEY) === "1"); // the menu in its own window
  const [menuTick, setMenuTick] = useState(0); // the menu window (re)loaded: send it the data again
  // hivey: the ⭐ Favorites bar in its own window, and what a click on one of its agents opens
  const [favsOut, setFavsOut] = useState(() => localStorage.getItem(FAVS_OUT_KEY) === "1");
  const [favTasksOut, setFavTasksOut] = useState(() => localStorage.getItem(FAVTASKS_OUT_KEY) === "1");
  const [favClick, setFavClick] = useState<FavClick>(loadFavClick);
  const favClickRef = useRef(favClick);
  favClickRef.current = favClick;
  const detailsModeRef = useRef(detailsMode); // ⓘ on a favorite opens Details where Settings says
  detailsModeRef.current = detailsMode;
  const fleetAskRef = useRef<((d: unknown) => void) | null>(null);

  useEffect(() => {
    initHome().catch(() => {});
    api.startupView().then((v) => {
      if (v === "showcase") setView({ type: "showcase" });
      else if (v === "cg-last") {
        const last = Object.keys(loadCgChats()).sort().pop();
        if (last) setView({ type: "chatgpt", id: last });
      } else if (v?.startsWith("cg:")) setView({ type: "chatgpt", id: v.slice(3) });
      else if (v?.startsWith("fleet:")) setView({ type: "fleet", v: v.slice(6) });
    }, () => {});
  }, []);

  // Persist chats (debounced: streaming updates many times a second).
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(STORE, JSON.stringify(chats)), 800);
    return () => clearTimeout(t);
  }, [chats]);

  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(CG_STORE, JSON.stringify(cgChats)), 800);
    return () => clearTimeout(t);
  }, [cgChats]);

  // superapp's chats show on the hivey fleet page (Agents, Tasks) through ~/.hivey/superapp/desks.json.
  useEffect(() => {
    const t = setTimeout(() => api.publishDesks(buildDesks(Object.values(chats), Object.values(cgChats))).catch((e) => api.uiLog(`publish desks failed: ${e}`)), 1500);
    return () => clearTimeout(t);
  }, [chats, cgChats]);

  useEffect(() => {
    const un = onClaude(
      (id, line) =>
        setChats((all) => {
          const c = all[id];
          if (!c) return all;
          let ev: unknown;
          try {
            ev = JSON.parse(line);
          } catch {
            return all;
          }
          return { ...all, [id]: { ...c, chat: applyEvent(c.chat, ev), activeAt: Date.now() } };
        }),
      (id, code, stderr) =>
        setChats((all) => {
          const c = all[id];
          if (!c) return all;
          const error = code !== 0 && !c.chat.error ? stderr.trim().split("\n").slice(-6).join("\n") || `claude exited with ${code}` : c.chat.error;
          return { ...all, [id]: { ...c, chat: { ...c.chat, busy: false, error } } };
        }),
    );
    return () => {
      un.then((fns) => fns.forEach((f) => f()));
    };
  }, []);

  const refreshAgents = useCallback(() => {
    api.hiveyAgents().then(
      (r) => {
        setSwarms(r.swarms ?? []);
        setHiveyError(null);
      },
      (e) => setHiveyError(String(e)),
    );
    api.hiveyPanes().then(setPanes, (e) => setHiveyError(String(e)));
    for (const s of hvSessions.current) {
      Promise.all([api.hiveyPanes(s), api.hiveyAgents(s)]).then(
        ([p, r]) => setExtra((all) => ({ ...all, [s]: { panes: p, swarms: r.swarms ?? [] } })),
        () => setExtra((all) => { const { [s]: _gone, ...rest } = all; return rest; }), // stopped: its chats leave
      );
    }
  }, []);
  useEffect(() => {
    refreshAgents();
    const t = setInterval(refreshAgents, 5000);
    return () => clearInterval(t);
  }, [refreshAgents]);

  // The embedded fleet page (127.0.0.1) asks to open an agent: show its chat here, not its terminal.
  useEffect(() => {
    // hivey: ⓘ / 📊 on a favorite: the report Details opens on, and a new n each click (it reopens a hidden panel)
    const asked = (d: any) => (d.details === true ? { n: Date.now(), ...(typeof d.report === "string" && d.report ? { report: d.report } : {}) } : {});  // eslint-disable-line @typescript-eslint/no-explicit-any
    // hivey: one handler for the fleet page's asks and the ⭐ Favorites bar's (fleetAskRef)
    const handle = (d: any) => {  // eslint-disable-line @typescript-eslint/no-explicit-any
      if (d && typeof d.hivey === "string" && d.hivey.startsWith("open-")) api.uiLog(`fleet asks: ${d.hivey} ${d.pane ?? d.id ?? d.chat ?? ""}`);
      // hivey: ⧉ Pop out on the fleet's Favorites row: the ⭐ Favorites bar in its own window
      if (d && d.hivey === "favs-out") {
        // open it now, even when Settings already says on (a window that failed or was lost reopens);
        // from the Tasks page: the 📋 Tasks bar
        const tasks = d.tasks === true;
        (tasks ? setFavTasksOut : setFavsOut)(true);
        api.favoritesWindow(true, tasks).then(() => api.uiLog(`${tasks ? "tasks" : "favorites"} bar: opened`), (err) => api.uiLog(`favorites window: ${err}`));
        return;
      }
      // A link or dashboard the page wants in a new tab: your default browser (http/https only)
      if (d && d.hivey === "open-url" && typeof d.url === "string" && /^https?:\/\//.test(d.url)) {
        api.openExternal(d.url).catch((err) => api.uiLog(`open url: ${err}`));
        return;
      }
      // ⓘ Details in its own window (Settings → Details panel → its own window)
      if (d && d.hivey === "open-details" && typeof d.id === "string") {
        api.detailsWindow(d.id).catch((err) => api.uiLog(`details window: ${err}`));
        return;
      }
      // 🗑 Delete on a chat's card: delete the chat here; it then leaves the fleet's walls (desks.json).
      if (d && d.hivey === "delete-chat" && typeof d.chat === "string") {
        if (d.kind === "chatgpt") removeCgChatRef.current(d.chat);
        else if (d.kind === "claude") removeChatRef.current(d.chat);
        return;
      }
      // A superapp chat on the fleet page (its desk from desks.json): open that chat here.
      if (d && d.hivey === "open-chat" && typeof d.chat === "string") {
        if (d.kind === "chatgpt") setView({ type: "chatgpt", id: d.chat });
        else if (d.kind === "claude") setView({ type: "claude", id: d.chat });
        return;
      }
      // A Claude Code session outside hivey (a plain terminal tab): its rich chat from its session log.
      if (d && d.hivey === "open-outside" && typeof d.id === "string" && typeof d.session === "string" && typeof d.cwd === "string") {
        const outside: AgentChat = { id: d.id, group: "outside hivey", title: typeof d.name === "string" ? d.name : d.cwd, cwd: d.cwd, session: d.session, status: typeof d.status === "string" ? d.status : "idle", kind: "claude", queued: 0, main: false, outside: true };
        setView((prev) => ({ type: "agent", pane: d.id, name: outside.title, details: d.details === true, outside, ...asked(d), from: prev?.type === "fleet" ? prev.v : prev?.type === "agent" ? prev.from : undefined }));
        return;
      }
      if (!d || d.hivey !== "open-agent" || typeof d.pane !== "string" || !d.pane) return;
      const name = typeof d.name === "string" ? d.name : undefined;
      // An agent of a named hivey session: from now on its chats are read through that session (no terminal
      // needed: the session's server answers on its own).
      const hv = typeof d.hvSession === "string" && HV_SESSION.test(d.hvSession) ? d.hvSession : undefined;
      if (hv && !hvSessions.current.includes(hv)) {
        hvSessions.current = [...hvSessions.current, hv];
        localStorage.setItem(HV_SESSIONS_KEY, JSON.stringify(hvSessions.current));
      }
      const pane = hv ? `${hv}/${d.pane}` : d.pane;
      // Remember the fleet view it came from: it stays lit in the menu and "← back" returns to it.
      setView((prev) => ({ type: "agent", pane, name, details: d.details === true, ...asked(d), from: prev?.type === "fleet" ? prev.v : prev?.type === "agent" ? prev.from : undefined }));
      refreshAgents();
    };
    fleetAskRef.current = handle;
    const onMessage = (e: MessageEvent) => {
      if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(e.origin)) return;
      handle(e.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [refreshAgents]);

  const newChat = () => {
    const id = newId();
    setChats((all) => ({ ...all, [id]: { id, title: "New chat", chat: { messages: [] }, settings: { ...DEFAULTS, cwd: defaultCwd(), permissionMode: defaultPerms() } } }));
    setView({ type: "claude", id });
  };

  // ＋ New agent: a Claude chat that runs the agent creator; it asks what the agent is for, then builds
  // and launches it (it shows up in Agents). The prompt waits in the queue and goes out at once.
  const newAgent = () => {
    const id = newId();
    const prompt = "/hivey-agent-creator Create a new hivey agent. Start by asking me what the agent should do.";
    setChats((all) => ({ ...all, [id]: { id, title: "🛸 New agent", chat: { messages: [] }, queued: [prompt], settings: { ...DEFAULTS, cwd: defaultCwd(), permissionMode: defaultPerms() } } }));
    setView({ type: "claude", id });
  };

  const sendClaude = (id: string, typed: string) => {
    const c = chats[id];
    if (!c) return;
    if (c.chat.busy) {  // Claude is working: keep it for the next message
      setChats((all) => (all[id] ? { ...all, [id]: { ...all[id], queued: [...(all[id].queued ?? []), typed] } } : all));
      return;
    }
    const text = [...(c.queued ?? []), typed].filter((t) => t.trim()).join("\n\n");
    if (!text) return;
    setChats((all) => ({
      ...all,
      [id]: {
        ...c,
        title: c.chat.messages.length === 0 && c.title === "New chat" ? text.slice(0, 48) : c.title,
        chat: { ...c.chat, busy: true, error: undefined, messages: [...c.chat.messages, userMessage(text)] },
        queued: [],
        youAt: Date.now(),
        youFirstAt: c.youFirstAt ?? Date.now(),
        youSaid: text,
        activeAt: Date.now(),
      },
    }));
    api
      .claudeSend({ chatId: id, prompt: text, sessionId: c.chat.sessionId, cwd: c.settings.cwd, model: c.settings.model, permissionMode: c.settings.permissionMode, rich: c.settings.rich })
      .catch((e) => setChats((all) => ({ ...all, [id]: { ...all[id], chat: { ...all[id].chat, busy: false, error: String(e) } } })));
  };

  // A turn ended and messages were queued meanwhile: send them now as one message (not after Stop or an error).
  const sendClaudeRef = useRef(sendClaude);
  sendClaudeRef.current = sendClaude;
  useEffect(() => {
    for (const c of Object.values(chats)) {
      if (!c.chat.busy && !c.chat.error && c.queued?.length) sendClaudeRef.current(c.id, "");
    }
  }, [chats]);

  const newCgChat = () => {
    const id = newId();
    setCgChats((all) => ({ ...all, [id]: { id, title: "New chat", turns: [], started: false, model: "", effort: "" } }));
    setView({ type: "chatgpt", id });
  };

  const patchCg = (id: string, f: (c: CgChat) => CgChat) => setCgChats((all) => (all[id] ? { ...all, [id]: f(all[id]) } : all));

  // Runs in App (not the view) so a reply lands in its chat even while you look at another one.
  const sendCg = async (id: string, text: string) => {
    const c = cgChats[id];
    if (!c || c.busy) return;
    patchCg(id, (x) => ({
      ...x,
      title: x.turns.length === 0 && x.title === "New chat" ? text.slice(0, 48) : x.title,
      turns: [...x.turns, { role: "user", text, at: Date.now() }],
      busy: true,
      since: Date.now(),
    }));
    try {
      const r = await api.chatgptSend(id, text, !c.started, c.model || undefined, c.effort || undefined);
      const ok = r.code === 0;
      patchCg(id, (x) => ({
        ...x,
        started: x.started || ok,
        turns: [...x.turns, { role: "assistant", text: r.text, html: r.html, at: Date.now(), error: ok ? undefined : r.stderr || `exit ${r.code}` }],
      }));
    } catch (e) {
      patchCg(id, (x) => ({ ...x, turns: [...x.turns, { role: "assistant", text: "", error: String(e) }] }));
    } finally {
      patchCg(id, (x) => ({ ...x, busy: false, since: undefined }));
      api.chatgptRelease(id).catch(() => {});
    }
  };

  // Copies the latest answer again from the ChatGPT app (reopens this chat there first).
  const rereadCg = async (id: string) => {
    const c = cgChats[id];
    if (!c || c.busy || !c.started) return;
    patchCg(id, (x) => ({ ...x, busy: true, since: Date.now() }));
    try {
      const r = await api.chatgptReread(id);
      patchCg(id, (x) => {
        const turns = x.turns.slice();
        let i = turns.length - 1;
        while (i >= 0 && turns[i].role !== "assistant") i--;
        if (r.code !== 0 || i < 0) return { ...x, turns: [...turns, { role: "assistant", text: "", error: r.stderr || `re-read failed (exit ${r.code})` }] };
        turns[i] = { ...turns[i], text: r.text || turns[i].text, html: r.html ?? turns[i].html, error: undefined };
        return { ...x, turns };
      });
    } catch (e) {
      patchCg(id, (x) => ({ ...x, turns: [...x.turns, { role: "assistant", text: "", error: String(e) }] }));
    } finally {
      patchCg(id, (x) => ({ ...x, busy: false, since: undefined }));
      api.chatgptRelease(id).catch(() => {});
    }
  };

  const removeCgChat = (id: string) => {
    setCgChats((all) => {
      const { [id]: _, ...rest } = all;
      return rest;
    });
    if (view?.type === "chatgpt" && view.id === id) setView(null);
  };

  const removeChat = (id: string) => {
    if (chats[id]?.chat.busy) api.claudeStop(id).catch(() => {}); // a chat deleted mid-turn stops its claude run too
    setChats((all) => {
      const { [id]: _, ...rest } = all;
      return rest;
    });
    if (view?.type === "claude" && view.id === id) setView(null);
  };

  // The message listener is set up once; these always call the current versions.
  const removeChatRef = useRef(removeChat);
  removeChatRef.current = removeChat;
  const removeCgChatRef = useRef(removeCgChat);
  removeCgChatRef.current = removeCgChat;

  const ordered = Object.values(chats).sort((a, b) => b.id.localeCompare(a.id));
  const cgOrdered = Object.values(cgChats).sort((a, b) => b.id.localeCompare(a.id));
  const cgActive = view?.type === "chatgpt" ? cgChats[view.id] : undefined;
  // The busy chat that started first holds the app; the others wait in line.
  const cgFirst = Object.values(cgChats).filter((c) => c.busy).sort((a, b) => (a.since ?? 0) - (b.since ?? 0))[0]?.id;
  const active = view?.type === "claude" ? chats[view.id] : undefined;
  const chatsOfAgents = [...agentChats(panes, swarms), ...Object.entries(extra).flatMap(([s, v]) => agentChats(v.panes, v.swarms, s))];
  const activeAgent = view?.type === "agent" ? view.outside ?? chatsOfAgents.find((a) => a.id === view.pane) : undefined;
  // The app log says what an agent view showed: its chat, or the "looking for" note (not in the pane list).
  const agentShown = view?.type === "agent" ? `${view.pane}: ${activeAgent ? "chat" : "not in the pane list"}` : "";
  useEffect(() => { if (agentShown) api.uiLog(`agent view ${agentShown}`); }, [agentShown]);
  // Details in its own window: when it is open, it follows the agent whose chat you open (opening a chat never opens it).
  const activeAgentId = activeAgent?.id;
  useEffect(() => {
    if (detailsMode === "window" && activeAgentId) api.detailsWindow(activeAgentId, true).catch((err) => api.uiLog(`details window: ${err}`));
  }, [detailsMode, activeAgentId]);

  const menuData: MenuData = {
    claude: ordered.filter((c) => c.chat.busy || active?.id === c.id).map((c) => ({ id: c.id, title: c.title, busy: !!c.chat.busy, active: active?.id === c.id })),
    cg: cgOrdered.filter((c) => c.busy || cgActive?.id === c.id).map((c) => ({ id: c.id, title: c.title, busy: !!c.busy, queued: !!c.busy && cgFirst !== c.id, active: cgActive?.id === c.id })),
    view: view?.type ?? null,
    fleet: view?.type === "fleet" ? view.v : view?.type === "agent" ? view.from : undefined,
    bg: bg[0],
    menuBg: pages.map.menu,
    hidden: navHidden,
  };
  // ← Back: the last page still there (a deleted chat is skipped); an agent chat opened from a fleet page
  // with nothing before it goes back to that page.
  const backTarget = (): { to: View; keep: number } | null => {
    const h = history.current;
    for (let i = h.length - 1; i >= 0; i--) {
      const v = h[i];
      if (v.type === "claude" && !chats[v.id]) continue;
      if (v.type === "chatgpt" && !cgChats[v.id]) continue;
      return { to: v, keep: i };
    }
    if (view?.type === "agent" && view.from) return { to: { type: "fleet", v: view.from }, keep: 0 };
    return null;
  };
  const canBack = historyLen > 0 || (view?.type === "agent" && !!view.from);
  const goBack = () => {
    const t = backTarget();
    history.current = history.current.slice(0, t?.keep ?? 0);
    setHistoryLen(history.current.length);
    if (!t) return;
    goingBack.current = true;
    setView(t.to);
  };
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  // ⌘← (or ⌘[) goes back. While you type in a box, ⌘← keeps moving the cursor to the line's start unless the box is empty.
  useEffect(() => {
    if (!canBack) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "[") return;
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable);
      if (typing && e.key === "ArrowLeft" && ((t as HTMLInputElement).value ?? t.textContent ?? "") !== "") return;
      e.preventDefault();
      goBackRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canBack]);
  const backCtx = useMemo(() => (canBack ? () => goBackRef.current() : null), [canBack]);
  const menuAct = (a: MenuAction) => {
    if (a.type === "claude") setView({ type: "claude", id: a.id });
    else if (a.type === "chatgpt") setView({ type: "chatgpt", id: a.id });
    else if (a.type === "remove-claude") removeChat(a.id);
    else if (a.type === "remove-chatgpt") removeCgChat(a.id);
    else if (a.type === "new-claude") newChat();
    else if (a.type === "new-chatgpt") newCgChat();
    else if (a.type === "new-agent") newAgent();
    else if (a.type === "showcase") setView({ type: "showcase" });
    else if (a.type === "settings") setView({ type: "settings" });
    else if (a.type === "fleet") setView({ type: "fleet", v: a.v });
    else if (a.type === "bg") setBg(a.bg);
    else if (a.type === "dock") setMenuOut(false);
  };
  // The popped-out menu window gets the menu's data whenever it changes and sends its clicks back.
  const actRef = useRef(menuAct);
  actRef.current = menuAct;
  const dataJson = JSON.stringify(menuData);
  useEffect(() => {
    if (menuOut) emitTo("menu", "menu-state", { data: JSON.parse(dataJson), acc: bg[2] }).catch(() => {});
  }, [menuOut, dataJson, bg]);
  useEffect(() => {
    const uns = [
      listen<MenuAction>("menu-action", (e) => {
        actRef.current(e.payload);
        // A click in the popped-out menu brings the app's window to the front (not for ⇲ dock).
        if (e.payload.type !== "dock") {
          api.raiseMain().catch((err) => api.uiLog(`raise app: ${err}`)); // Stage Manager aware (lib.rs raise_main)
        }
      }),
      listen("menu-ready", () => setMenuTick((n) => n + 1)),
      listen("menu-closed", () => setMenuOut(false)),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);
  useEffect(() => {
    if (menuOut && menuTick) emitTo("menu", "menu-state", { data: JSON.parse(dataJson), acc: bg[2] }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuTick]);
  useEffect(() => {
    localStorage.setItem(MENU_OUT_KEY, menuOut ? "1" : "");
    api.menuWindow(menuOut).catch((e) => api.uiLog(`menu window: ${e}`));
  }, [menuOut]);
  // hivey: the ⭐ Favorites bar window: open or closed as Settings says; its clicks open the agent here
  useEffect(() => {
    localStorage.setItem(FAVS_OUT_KEY, favsOut ? "1" : "");
    api.favoritesWindow(favsOut).then(() => api.uiLog(`favorites bar: ${favsOut ? "on" : "off"}`), (e) => api.uiLog(`favorites window: ${e}`));
  }, [favsOut]);
  useEffect(() => {
    localStorage.setItem(FAVTASKS_OUT_KEY, favTasksOut ? "1" : "");
    api.favoritesWindow(favTasksOut, true).then(() => api.uiLog(`tasks bar: ${favTasksOut ? "on" : "off"}`), (e) => api.uiLog(`tasks window: ${e}`));
  }, [favTasksOut]);
  useEffect(() => {
    const raise = () => api.raiseMain().catch((err) => api.uiLog(`raise app: ${err}`));
    // n: a new page each click, so the same favorite clicked again comes back to the middle
    // the 📋 Tasks bar's cards are on the Tasks page
    let onTasks = false;
    const card = (pick: string) => { setView({ type: "fleet", v: onTasks ? "tasks" : "room", pick, n: Date.now() }); raise(); };
    const uns = [
      listen("favs-closed", () => setFavsOut(false)),
      listen("favtasks-closed", () => setFavTasksOut(false)),
      listen<FavOpen>("favs-open", (e) => {
        const { name, agent, how, tasks, report } = e.payload;
        onTasks = tasks === true;
        const mode = how ?? favClickRef.current;
        api.uiLog(`favorites bar: ${mode} ${name}`);
        // not running now: its card in Agents, where it can be started
        if (!agent) return card(name);
        // ⓘ Details: beside its chat (as Settings → Details panel says), or in its own window
        if (mode === "details") {
          const ask = detailsModeRef.current === "window" ? null : detailsAsk(agent, report);
          if (ask && fleetAskRef.current) {
            fleetAskRef.current(ask);
            raise();
            return;
          }
          api.detailsWindow(agent.id, false, report).catch((err) => {
            api.uiLog(`favorites details: ${err}`);
            card(agent.id);
          });
          return;
        }
        // the terminal comes to the front by itself: the app stays behind it (app chats have none)
        if (mode === "terminal" && !agent.superapp) {
          api.agentTerminal(agent.id).catch((err) => {  // no terminal to show: its card instead
            api.uiLog(`favorites terminal: ${err}`);
            card(agent.id);
          });
          return;
        }
        const ask = mode === "card" ? null : chatAsk(agent);
        // a stopped or asleep agent has no chat yet: its card, with its Start button
        if (!ask || !fleetAskRef.current) return card(agent.id);
        fleetAskRef.current(ask);
        raise();
      }),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);

  return (
    <div className={`app ${bg[0] !== "plain" ? "themed" : ""}`} style={{ "--acc": bg[2] } as CSSProperties}>
      {!menuOut && <aside ref={menu.card} className={`sidebar ${menu.m.folded ? "folded" : ""}`} style={{ left: menu.m.x, top: menu.m.y, ...menuBgStyle(pages.map.menu) }}>
        <div className="brand" onPointerDown={menu.onGrab} onDoubleClick={menu.toggle} title="Drag to move · double-click to fold">
          <span className="logo"><svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="9" fill="#9befc8" /><path d="M10 9h7v9h6V9h7v23h-7V22h-6v10h-7z" fill="#122319" /></svg></span><span className="brand-name">hivey</span>
          <button className={`fold popout${favsOut ? " on" : ""}`} onClick={() => setFavsOut((x) => !x)} title={favsOut ? "Hide the ⭐ Favorites bar" : "Show your ⭐ favorite agents in a bar above every window"}>⭐</button>
          <button className="fold popout" onClick={() => setMenuOut(true)} title="Move the menu into its own window, anywhere on the screen">⧉</button>
          <button className="fold" onClick={menu.toggle} title={menu.m.folded ? "Open the menu" : "Fold the menu"}>{menu.m.folded ? "▸" : "–"}</button>
        </div>
        <MenuBody data={menuData} act={menuAct} />
      </aside>}
      <main className="main">
        <BackCtx.Provider value={backCtx}>
        {bg[0] !== "plain" && view?.type !== "fleet" && <div key={bg[0]} className="backdrop" style={{ backgroundImage: `url('${bgUrl(bg[0])}')` }} />}
        {view?.type !== "fleet" && (
          <select className="page-bg-pick" value={bg[0]} onChange={(e) => setBg(e.target.value)} title={`The background of ${pageKey === "chat" ? "the chats" : `the ${pageKey} page`} (each page keeps its own)`}>
            {allBackgrounds().map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        )}
        {active ? (
          <ClaudeView
            key={active.id}
            c={active}
            update={(f) => setChats((all) => (all[active.id] ? { ...all, [active.id]: f(all[active.id]) } : all))}
            onSend={(t) => sendClaude(active.id, t)}
            onStop={() => api.claudeStop(active.id)}
          />
        ) : activeAgent ? (
          <AgentView key={activeAgent.id} a={activeAgent} detailsMode={detailsMode} openDetails={view?.type === "agent" && view.details}
            report={view?.type === "agent" ? view.report : undefined} ask={view?.type === "agent" ? view.n : undefined}
            onMoved={(pane) => { setView((prev) => ({ type: "agent", pane, name: activeAgent.title.replace(/ \(outside hivey\)$/, ""), from: prev?.type === "agent" ? prev.from : undefined })); refreshAgents(); }} />
        ) : view?.type === "agent" ? (
          <div className="pane">
            <div className="muted pad">{hiveyError ?? `Looking for ${view.name ?? "the agent"}'s chat… (it is not in hivey's pane list yet)`}</div>
          </div>
        ) : view?.type === "fleet" ? (
          <FleetView v={view.v} pick={view.pick} n={view.n} />
        ) : view?.type === "showcase" ? (
          <ShowcaseView />
        ) : view?.type === "settings" ? (
          <SettingsView menuBg={pages.map.menu} setMenuBg={(v) => pages.set("menu", v)} onDetailsMode={setDetailsMode} onBackgrounds={onBackgrounds} navHidden={navHidden} setNavHidden={setNavHidden}
            favs={{ out: favsOut, setOut: setFavsOut, tasksOut: favTasksOut, setTasksOut: setFavTasksOut, click: favClick, setClick: (c) => { setFavClick(c); localStorage.setItem(FAV_CLICK_KEY, c); } }} />
        ) : cgActive ? (
          <ChatGptView
            key={cgActive.id}
            c={cgActive}
            update={(f) => patchCg(cgActive.id, f)}
            onSend={(t) => sendCg(cgActive.id, t)}
            onReread={() => rereadCg(cgActive.id)}
            waiting={!!cgActive.busy && cgFirst !== cgActive.id}
          />
        ) : (
          <div className="welcome">
            <h1>hivey</h1>
            <p className="muted">Claude Code, ChatGPT and your hivey agents in one window, with rich output.</p>
            <button className="primary" onClick={newChat}>New Claude chat</button>{" "}
            <button onClick={() => setView({ type: "showcase" })}>✨ See the showcase</button>
          </div>
        )}
        </BackCtx.Provider>
      </main>
      <Lightbox />
    </div>
  );
}
