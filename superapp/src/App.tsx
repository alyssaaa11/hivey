import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import DOMPurify from "dompurify";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyEvent, applyLines, userMessage, type Chat } from "./lib/claude";
import { api, initHome, onClaude, onUpdate, type AppInfo, type FleetSettings, type Swarm, type UpdateCheck } from "./lib/api";
import { findMedia } from "./lib/media";
import { Conversation } from "./render/MessageView";
import { Lightbox } from "./render/Lightbox";
import { showcase } from "./lib/showcase";
import { buildDesks } from "./lib/desks";
import { agentChats, type AgentChat, type Pane } from "./lib/agents";
import { Markdown } from "./render/Markdown";
import { MediaStrip } from "./render/Media";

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
}
const DEFAULTS: Settings = { cwd: "~", model: "opus", permissionMode: "default", rich: true };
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

type View = { type: "claude"; id: string } | { type: "agent"; pane: string; name?: string; from?: string } | { type: "chatgpt"; id: string } | { type: "showcase" } | { type: "settings" } | { type: "fleet"; v: string };

// ---------- composer ----------

function Composer({ onSend, busy, onStop, placeholder }: { onSend: (t: string) => void; busy?: boolean; onStop?: () => void; placeholder: string }) {
  const [text, setText] = useState("");
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setText("");
  };
  return (
    <div className="composer">
      <textarea
        value={text}
        placeholder={placeholder}
        rows={Math.min(10, Math.max(2, text.split("\n").length))}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {busy && onStop ? (
        <button className="primary stop" onClick={onStop}>Stop</button>
      ) : (
        <button className="primary" onClick={send} disabled={busy || !text.trim()}>Send</button>
      )}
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
            <option value="default">ask (deny in app)</option>
            <option value="acceptEdits">accept edits</option>
            <option value="plan">plan only</option>
            <option value="bypassPermissions">bypass all</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={c.settings.rich} onChange={(e) => set("rich", e.target.checked)} /> rich</label>
        {c.chat.costUsd !== undefined && <span className="muted small">${c.chat.costUsd.toFixed(3)}</span>}
      </div>
      <div className="scroll" ref={ref} onScroll={onScroll}>
        {c.chat.messages.length === 0 && (
          <div className="empty">
            <h2>New Claude chat</h2>
            <p className="muted">Runs Claude Code on your subscription. Answers can include tables, diagrams, charts, math, images, video and audio.</p>
          </div>
        )}
        <Conversation messages={c.chat.messages} />
        {c.chat.error && <div className="error">{c.chat.error}</div>}
      </div>
      <Composer onSend={onSend} busy={c.chat.busy} onStop={onStop} placeholder="Ask Claude…  (Enter to send, Shift+Enter for a new line)" />
    </div>
  );
}

// ---------- hivey agent ----------

function AgentView({ a, onBack }: { a: AgentChat; onBack?: () => void }) {
  const [chat, setChat] = useState<Chat>({ messages: [] });
  const [note, setNote] = useState<string | null>(null);
  const pos = useRef<{ file: string | null; offset: number }>({ file: null, offset: 0 });
  const { ref, onScroll } = useAutoScroll(chat.messages);

  useEffect(() => {
    pos.current = { file: null, offset: 0 };
    setChat({ messages: [] });
    let stop = false;
    const tick = async () => {
      try {
        // This chat's own session log when hivey knows it, else the folder's newest log.
        const r = await api.agentTranscript(a.cwd, a.session, pos.current.file, pos.current.offset);
        if (stop) return;
        pos.current = { file: r.file, offset: r.offset };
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

  const send = (t: string) => {
    const done = () => setNote(a.swarm ? null : "sent to the pane");
    const fail = (e: unknown) => setNote(`not sent: ${e}`);
    if (a.swarm && a.agentKey) api.hiveySend(a.swarm, a.agentKey, t).then(done, fail);
    else api.paneSend(a.id, t).then(done, fail);
  };

  return (
    <div className="pane">
      <div className="toolbar">
        {onBack && <button className="link" onClick={onBack} title="Back to the agent map">← back</button>}
        <strong>{a.group} / {a.title}</strong>
        <span className={`badge ${a.status}`}>{a.status}</span>
        <span className="muted small">{a.kind ?? "agent"} · {a.main ? "swarm agent" : "side chat"} · {a.cwd}</span>
      </div>
      <div className="scroll" ref={ref} onScroll={onScroll}>
        {a.kind && a.kind !== "claude" && <div className="muted">Rich transcripts are read from Claude Code session logs; this chat runs on {a.kind}.</div>}
        <Conversation messages={chat.messages} label={a.title} />
        {note && <div className="muted small">{note}</div>}
      </div>
      <Composer
        onSend={send}
        placeholder={a.swarm ? `Message ${a.swarm}/${a.agentKey} through the hivey bus (delivered when it's idle)…` : `Type into this chat's pane (${a.id}); Claude queues it if busy…`}
      />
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
      <Composer onSend={onSend} busy={c.busy} placeholder="Ask ChatGPT…" />
    </div>
  );
}

// ---------- hivey fleet page (left-menu section) ----------

const FLEET_VIEWS = [
  { v: "room", icon: "🛸", label: "Agents" },
  { v: "tasks", icon: "📋", label: "Tasks" },
  { v: "board", icon: "▦", label: "Board" },
  { v: "list", icon: "☰", label: "List" },
  { v: "jobs", icon: "📊", label: "Jobs" },
  { v: "dash", icon: "🖥", label: "Dashboards" },
  { v: "evolve", icon: "🔁", label: "Self-improve" },
];

/** The hivey fleet page's views, as a compact section of the left menu. */
function FleetSection({ active, onOpen }: { active?: string; onOpen: (v: string) => void }) {
  return (
    <div className="section">
      <div className="section-head">hivey</div>
      <div className="fleet-grid">
        {FLEET_VIEWS.map((f) => (
          <button key={f.v} className={`fleet-chip ${active === f.v ? "on" : ""}`} onClick={() => onOpen(f.v)} title={`hivey ${f.label}`}>
            <span className="fleet-icon">{f.icon}</span>
            <span>{f.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function FleetView({ v }: { v: string }) {
  const [base, setBase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.fleetUrl().then(setBase, (e) => setError(String(e)));
  }, []);
  const label = FLEET_VIEWS.find((f) => f.v === v)?.label ?? v;
  // Full view: the page drops its own header (embed=1); the left menu is the only menu.
  return (
    <div className="fleet-pane">
      {error && <div className="error" style={{ margin: 16 }}>{error}</div>}
      {!base && !error && <div className="muted small pad">starting the hivey fleet page…</div>}
      {base && (
        <>
          <iframe key={v} className="fleet-frame" src={`${base}?view=${v}&embed=1`} title={`hivey ${label}`} onLoad={() => api.uiLog(`fleet page loaded: ${v}`)} />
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
        <strong>✨ Showcase</strong>
        <span className="muted small">a sample chat with every kind of rich output · nothing here is sent anywhere</span>
      </div>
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

// ---------- chat background (the hivey Tasks room wallpapers, public/rooms/<id>.jpg) ----------

const BG_KEY = "superapp.chatBg.v1";
/** id, label, accent colour (r g b) for the glass cards; "plain" is the old flat look. */
const BACKGROUNDS: [string, string, string][] = [
  ["plain", "⬛ Plain", "245 184 61"], ["beach", "🏝 Beach", "45 212 191"], ["space", "🪐 Space", "167 139 250"],
  ["craft", "🚀 Spacecraft", "56 189 248"], ["nature", "🌲 Nature", "134 239 172"], ["office", "🏢 Office", "251 191 36"],
  ["newyork", "🗽 New York", "96 165 250"], ["sea", "🌊 Sea", "251 146 60"], ["singularity", "🕳 Singularity", "251 146 60"],
  ["deepspace", "🌌 Deep space", "129 140 248"],
];

function useChatBackground() {
  const [bg, setBg] = useState(() => {
    const v = localStorage.getItem(BG_KEY);
    return BACKGROUNDS.some((b) => b[0] === v) ? (v as string) : "beach";
  });
  useEffect(() => localStorage.setItem(BG_KEY, bg), [bg]);
  return [BACKGROUNDS.find((b) => b[0] === bg) ?? BACKGROUNDS[0], setBg] as const;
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
const FLEET_SPACES: [string, string][] = [["random", "new each time"], ["1", "violet"], ["2", "emerald"], ["3", "crimson"], ["4", "deep blue"], ["5", "golden suns"], ["6", "singularity"]];

/** The fleet page's own settings (its header ⚙, hidden inside the app) and the terminal colour. */
function FleetSettingsCards() {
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
        setNote(j.error ?? "Saved.");
      },
      (e) => setNote(String(e)),
    );
  };
  const row = (label: string, key: "every" | "track" | "space" | "room_theme", opts: [string, string][], fallback: string) => (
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
        <p className="muted small">Agents, Tasks, Board and the other hivey views. Saved for every browser too.</p>
        {row("🎵 Music", "track", FLEET_TRACKS, "random")}
        {row("⏱ Updates", "every", FLEET_EVERY, "minute")}
        {row("🌌 Agents background", "space", FLEET_SPACES, "random")}
        {row("🏝 Tasks room", "room_theme", [["grid", "🟦 Grid"], ...BACKGROUNDS.filter(([k]) => k !== "plain").map(([k, l]) => [k, l] as [string, string])], "grid")}
      </div>
      <div className="settings-card">
        <h2>🖥️ Agent terminals</h2>
        <p className="muted small">What 🖥️ Terminal on an agent's card opens (only that agent in a new window, or hivey with all your agents, on it), and the Terminal profile its window uses, from the profiles installed in Terminal. Windows already open change too.</p>
        <label className="set-row">
          <span>Opens</span>
          <select value={cur?.term_open_mode ?? "attach"} disabled={!cur} onChange={(e) => set({ term_open_mode: e.target.value })}>
            <option value="attach">only the agent, in a new window</option>
            <option value="hivey">hivey (all agents), on the agent</option>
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

function SettingsView({ bg, setBg }: { bg: string; setBg: (b: string) => void }) {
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
      <div className="toolbar"><strong>⚙ Settings</strong></div>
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
          <h2>💬 Chats</h2>
          <label className="set-row">
            <span>Background</span>
            <select value={bg} onChange={(e) => setBg(e.target.value)}>
              {BACKGROUNDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <div className="set-row"><span>Text size</span><span className="muted">⌘ + bigger · ⌘ − smaller · ⌘ 0 reset</span></div>
        </div>
        <FleetSettingsCards />
      </div>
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
}
export type MenuAction =
  | { type: "claude" | "chatgpt" | "remove-claude" | "remove-chatgpt"; id: string }
  | { type: "new-claude" | "new-chatgpt" | "showcase" | "settings" | "dock" }
  | { type: "fleet"; v: string }
  | { type: "bg"; bg: string };

function MenuBody({ data, act }: { data: MenuData; act: (a: MenuAction) => void }) {
  const [choosing, setChoosing] = useState(false); // the "new chat" picker: Claude Code or ChatGPT
  return (
    <>
      <div className="section">
        <div className="section-head">Chats <button className="link" onClick={() => setChoosing((x) => !x)}>{choosing ? "cancel" : "+ new chat"}</button></div>
        {choosing && (
          <div className="new-chat">
            <button onClick={() => { setChoosing(false); act({ type: "new-claude" }); }}><span>✳️</span>Claude Code</button>
            <button onClick={() => { setChoosing(false); act({ type: "new-chatgpt" }); }}><span>💬</span>ChatGPT</button>
          </div>
        )}
        {/* Every chat is on the hivey Agents and Tasks walls; here only the open or working ones. */}
        <div className="muted small menu-hint">All chats are in hivey Agents and Tasks</div>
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
      <div className={`item ${data.view === "showcase" ? "active" : ""}`} onClick={() => act({ type: "showcase" })}>
        <span className="item-title">✨ Showcase</span>
      </div>
      <div className={`item ${data.view === "settings" ? "active" : ""}`} onClick={() => act({ type: "settings" })}>
        <span className="item-title">⚙ Settings</span>
      </div>
      <FleetSection active={data.fleet} onOpen={(v) => act({ type: "fleet", v })} />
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
  // The top strip and the title move the window (the window has no title bar of its own).
  const drag = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    getCurrentWindow().startDragging().catch((err) => api.uiLog(`menu drag: ${err}`));
  };
  return (
    <div className="menu-window" style={{ "--acc": state?.acc ?? "245 184 61" } as CSSProperties}>
      <div className="menu-drag" data-tauri-drag-region onMouseDown={drag} title="Drag to move the menu" />
      <aside className="sidebar">
        <div className="brand" data-tauri-drag-region onMouseDown={drag}>
          <span className="grip" data-tauri-drag-region>⠿</span>hivey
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
  const [swarms, setSwarms] = useState<Swarm[]>([]);
  const [panes, setPanes] = useState<Pane[]>([]);
  const [hiveyError, setHiveyError] = useState<string | null>(null);
  const [cgChats, setCgChats] = useState<Record<string, CgChat>>(loadCgChats);
  useChatZoom();
  const [bg, setBg] = useChatBackground();
  const menu = useFloatingMenu();
  const [menuOut, setMenuOut] = useState(() => localStorage.getItem(MENU_OUT_KEY) === "1"); // the menu in its own window
  const [menuTick, setMenuTick] = useState(0); // the menu window (re)loaded: send it the data again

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
  }, []);
  useEffect(() => {
    refreshAgents();
    const t = setInterval(refreshAgents, 5000);
    return () => clearInterval(t);
  }, [refreshAgents]);

  // The embedded fleet page (127.0.0.1) asks to open an agent: show its chat here, not its terminal.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const d = e.data;
      if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(e.origin)) return;
      // A superapp chat on the fleet page (its desk from desks.json): open that chat here.
      if (d && d.hivey === "open-chat" && typeof d.chat === "string") {
        if (d.kind === "chatgpt") setView({ type: "chatgpt", id: d.chat });
        else if (d.kind === "claude") setView({ type: "claude", id: d.chat });
        return;
      }
      if (!d || d.hivey !== "open-agent" || typeof d.pane !== "string" || !d.pane) return;
      const name = typeof d.name === "string" ? d.name : undefined;
      // Remember the fleet view it came from: it stays lit in the menu and "← back" returns to it.
      setView((prev) => ({ type: "agent", pane: d.pane, name, from: prev?.type === "fleet" ? prev.v : prev?.type === "agent" ? prev.from : undefined }));
      refreshAgents();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [refreshAgents]);

  const newChat = () => {
    const id = newId();
    setChats((all) => ({ ...all, [id]: { id, title: "New chat", chat: { messages: [] }, settings: { ...DEFAULTS } } }));
    setView({ type: "claude", id });
  };

  const sendClaude = (id: string, text: string) => {
    const c = chats[id];
    if (!c) return;
    setChats((all) => ({
      ...all,
      [id]: {
        ...c,
        title: c.chat.messages.length === 0 && c.title === "New chat" ? text.slice(0, 48) : c.title,
        chat: { ...c.chat, busy: true, error: undefined, messages: [...c.chat.messages, userMessage(text)] },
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
    setChats((all) => {
      const { [id]: _, ...rest } = all;
      return rest;
    });
    if (view?.type === "claude" && view.id === id) setView(null);
  };

  const ordered = Object.values(chats).sort((a, b) => b.id.localeCompare(a.id));
  const cgOrdered = Object.values(cgChats).sort((a, b) => b.id.localeCompare(a.id));
  const cgActive = view?.type === "chatgpt" ? cgChats[view.id] : undefined;
  // The busy chat that started first holds the app; the others wait in line.
  const cgFirst = Object.values(cgChats).filter((c) => c.busy).sort((a, b) => (a.since ?? 0) - (b.since ?? 0))[0]?.id;
  const active = view?.type === "claude" ? chats[view.id] : undefined;
  const chatsOfAgents = agentChats(panes, swarms);
  const activeAgent = view?.type === "agent" ? chatsOfAgents.find((a) => a.id === view.pane) : undefined;

  const menuData: MenuData = {
    claude: ordered.filter((c) => c.chat.busy || active?.id === c.id).map((c) => ({ id: c.id, title: c.title, busy: !!c.chat.busy, active: active?.id === c.id })),
    cg: cgOrdered.filter((c) => c.busy || cgActive?.id === c.id).map((c) => ({ id: c.id, title: c.title, busy: !!c.busy, queued: !!c.busy && cgFirst !== c.id, active: cgActive?.id === c.id })),
    view: view?.type ?? null,
    fleet: view?.type === "fleet" ? view.v : view?.type === "agent" ? view.from : undefined,
    bg: bg[0],
  };
  const menuAct = (a: MenuAction) => {
    if (a.type === "claude") setView({ type: "claude", id: a.id });
    else if (a.type === "chatgpt") setView({ type: "chatgpt", id: a.id });
    else if (a.type === "remove-claude") removeChat(a.id);
    else if (a.type === "remove-chatgpt") removeCgChat(a.id);
    else if (a.type === "new-claude") newChat();
    else if (a.type === "new-chatgpt") newCgChat();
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
          const w = getCurrentWindow();
          w.unminimize().then(() => w.show()).then(() => w.setFocus()).catch((err) => api.uiLog(`raise app: ${err}`));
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

  return (
    <div className={`app ${bg[0] !== "plain" ? "themed" : ""}`} style={{ "--acc": bg[2] } as CSSProperties}>
      {!menuOut && <aside ref={menu.card} className={`sidebar ${menu.m.folded ? "folded" : ""}`} style={{ left: menu.m.x, top: menu.m.y }}>
        <div className="brand" onPointerDown={menu.onGrab} onDoubleClick={menu.toggle} title="Drag to move · double-click to fold">
          <span className="grip">⠿</span>hivey
          <button className="fold popout" onClick={() => setMenuOut(true)} title="Move the menu into its own window, anywhere on the screen">⧉</button>
          <button className="fold" onClick={menu.toggle} title={menu.m.folded ? "Open the menu" : "Fold the menu"}>{menu.m.folded ? "▸" : "–"}</button>
        </div>
        <MenuBody data={menuData} act={menuAct} />
      </aside>}
      <main className="main">
        {bg[0] !== "plain" && view?.type !== "fleet" && <div key={bg[0]} className="backdrop" style={{ backgroundImage: `url('/rooms/${bg[0]}.jpg')` }} />}
        {active ? (
          <ClaudeView
            key={active.id}
            c={active}
            update={(f) => setChats((all) => (all[active.id] ? { ...all, [active.id]: f(all[active.id]) } : all))}
            onSend={(t) => sendClaude(active.id, t)}
            onStop={() => api.claudeStop(active.id)}
          />
        ) : activeAgent ? (
          <AgentView key={activeAgent.id} a={activeAgent} onBack={view?.type === "agent" && view.from ? () => setView({ type: "fleet", v: view.from! }) : undefined} />
        ) : view?.type === "agent" ? (
          <div className="pane">
            <div className="muted pad">{hiveyError ?? `Looking for ${view.name ?? "the agent"}'s chat… (it is not in hivey's pane list yet)`}</div>
          </div>
        ) : view?.type === "fleet" ? (
          <FleetView v={view.v} />
        ) : view?.type === "showcase" ? (
          <ShowcaseView />
        ) : view?.type === "settings" ? (
          <SettingsView bg={bg[0]} setBg={setBg} />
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
      </main>
      <Lightbox />
    </div>
  );
}
