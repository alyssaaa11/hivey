import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { applyEvent, applyLines, userMessage, type Chat } from "./lib/claude";
import { api, initHome, onClaude, type Swarm } from "./lib/api";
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

type View = { type: "claude"; id: string } | { type: "agent"; pane: string; name?: string; from?: string } | { type: "chatgpt"; id: string } | { type: "showcase" } | { type: "fleet"; v: string };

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

// ---------- app ----------

export default function App() {
  const [chats, setChats] = useState<Record<string, ClaudeChat>>(loadChats);
  const [view, setView] = useState<View | null>(null);
  const [swarms, setSwarms] = useState<Swarm[]>([]);
  const [panes, setPanes] = useState<Pane[]>([]);
  const [hiveyError, setHiveyError] = useState<string | null>(null);
  const [cgChats, setCgChats] = useState<Record<string, CgChat>>(loadCgChats);
  const [choosing, setChoosing] = useState(false); // the "new chat" picker: Claude Code or ChatGPT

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

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">superapp</div>
        <div className="section">
          <div className="section-head">Chats <button className="link" onClick={() => setChoosing((x) => !x)}>{choosing ? "cancel" : "+ new chat"}</button></div>
          {choosing && (
            <div className="new-chat">
              <button onClick={() => { setChoosing(false); newChat(); }}><span>✳️</span>Claude Code</button>
              <button onClick={() => { setChoosing(false); newCgChat(); }}><span>💬</span>ChatGPT</button>
            </div>
          )}
          {/* Every chat is on the hivey Agents and Tasks walls; here only the open or working ones. */}
          <div className="muted small menu-hint">All chats are in hivey Agents and Tasks</div>
          {ordered.filter((c) => c.chat.busy || active?.id === c.id).map((c) => (
            <div key={c.id} className={`item ${active?.id === c.id ? "active" : ""}`} onClick={() => setView({ type: "claude", id: c.id })}>
              <span className={`dot ${c.chat.busy ? "working" : ""}`} />
              <span className="item-kind">✳️</span>
              <span className="item-title">{c.title}</span>
              <button className="x" title="delete chat" onClick={(e) => { e.stopPropagation(); removeChat(c.id); }}>×</button>
            </div>
          ))}
          {cgOrdered.filter((c) => c.busy || cgActive?.id === c.id).map((c) => (
            <div key={c.id} className={`item ${cgActive?.id === c.id ? "active" : ""}`} onClick={() => setView({ type: "chatgpt", id: c.id })}>
              <span className={`dot ${c.busy ? (cgFirst === c.id ? "working" : "queued") : ""}`} />
              <span className="item-kind">💬</span>
              <span className="item-title">{c.title}</span>
              <button className="x" title="delete chat" onClick={(e) => { e.stopPropagation(); removeCgChat(c.id); }}>×</button>
            </div>
          ))}
        </div>
        <div className={`item ${view?.type === "showcase" ? "active" : ""}`} onClick={() => setView({ type: "showcase" })}>
          <span className="item-title">✨ Showcase</span>
        </div>
        <FleetSection active={view?.type === "fleet" ? view.v : view?.type === "agent" ? view.from : undefined} onOpen={(v) => setView({ type: "fleet", v })} />
      </aside>
      <main className="main">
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
            <h1>superapp</h1>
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
