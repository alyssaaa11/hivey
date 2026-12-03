import { useEffect, useState } from "react";
import type { Block, Msg } from "../lib/claude";
import { findMedia, type MediaRef } from "../lib/media";
import { Markdown } from "./Markdown";
import { fromYou, parseBus, type BusMessage } from "../lib/bus";
import { ThumbStrip } from "./Media";
import { suggestReplies } from "../lib/replies";

type Tool = Extract<Block, { kind: "tool" }>;
type Piece = { kind: "text"; text: string; key: string } | { kind: "run"; blocks: Block[]; media: MediaRef[]; key: string };

function summarize(input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const v = i.description ?? i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.prompt;
  return typeof v === "string" ? v.split("\n")[0].slice(0, 160) : "";
}

const stateOf = (b: Tool) => (b.result === undefined ? "running" : b.isError ? "error" : "done");

function ToolRow({ b }: { b: Tool }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tool-row ${stateOf(b)}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="dot" />
        <span className="tool-name">{b.name}</span>
        <span className="tool-sum">{summarize(b.input)}</span>
        <span className="chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="tool-body">
          <pre className="small">{JSON.stringify(b.input, null, 2)}</pre>
          {b.result !== undefined && <pre className="small result">{b.result.slice(0, 20000)}</pre>}
        </div>
      )}
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tool-row thinking">
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="think-icon">✻</span>
        <span className="tool-name">Thinking</span>
        <span className="tool-sum">{text.split("\n")[0].slice(0, 160)}</span>
        <span className="chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}

/** A run of tool calls and thinking between two pieces of text, folded into one line. */
function Run({ blocks, media, live }: { blocks: Block[]; media: MediaRef[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = blocks.filter((b): b is Tool => b?.kind === "tool");
  const running = tools.find((t) => t.result === undefined);
  const errors = tools.filter((t) => t.isError).length;
  const names = [...new Set(tools.map((t) => t.name))];
  const state = running && live ? "running" : errors ? "error" : "done";
  const label = running && live
    ? `${running.name}: ${summarize(running.input) || "working…"}`
    : tools.length
      ? `${tools.length} ${tools.length === 1 ? "step" : "steps"} · ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}`
      : "Thought about it";
  return (
    <div className={`run ${state}`}>
      <button className="run-head" onClick={() => setOpen(!open)}>
        <span className="dot" />
        <span className="run-label">{label}</span>
        {errors > 0 && <span className="run-err">{errors} failed</span>}
        <span className="chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="run-body">
          {blocks.map((b, i) =>
            b?.kind === "tool" ? <ToolRow key={b.id ?? i} b={b} /> : b?.kind === "thinking" ? <Thinking key={i} text={b.text} /> : null,
          )}
        </div>
      )}
      <ThumbStrip refs={media} />
    </div>
  );
}

/** Splits a turn's blocks into text and folded runs; media shown in text or earlier is not repeated. */
function pieces(msgs: Msg[], seen: Set<string>): Piece[] {
  const blocks = msgs.flatMap((m) => m.blocks.filter(Boolean));
  const inText = new Set<string>();
  for (const b of blocks) if (b.kind === "text") for (const r of findMedia(b.text)) inText.add(r.src);
  const out: Piece[] = [];
  let run: Block[] = [];
  const flush = () => {
    if (!run.length) return;
    const media: MediaRef[] = [];
    for (const b of run) {
      if (b.kind !== "tool") continue;
      for (const r of findMedia(`${JSON.stringify(b.input)}\n${b.result ?? ""}`)) {
        if (seen.has(r.src) || inText.has(r.src)) continue;
        seen.add(r.src);
        media.push(r);
      }
    }
    out.push({ kind: "run", blocks: run, media, key: `r${out.length}` });
    run = [];
  };
  for (const b of blocks) {
    if (b.kind === "text") {
      flush();
      out.push({ kind: "text", text: b.text, key: `t${out.length}` });
    } else run.push(b);
  }
  flush();
  for (const s of inText) seen.add(s);
  return out;
}

/** Consecutive assistant messages form one turn with a single header. */
function turns(messages: Msg[]): Msg[][] {
  const out: Msg[][] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (last && m.role === "assistant" && last[0].role === "assistant") last.push(m);
    else out.push([m]);
  }
  return out;
}

/** A message another agent sent through the hivey bus: one muted line, the whole text on click. */
function BusNote({ m }: { m: BusMessage }) {
  const [open, setOpen] = useState(false);
  return (
    <button className={`bus-note ${open ? "open" : ""}`} onClick={() => setOpen((x) => !x)} title={open ? "Show less" : "Show the whole message"}>
      <span className="bus-from">📨 {m.urgent ? "⚡ " : ""}{m.from}{m.fyi ? " · FYI" : ""}</span>
      <span className="bus-text">{open ? m.text : m.text.split("\n")[0]}</span>
    </button>
  );
}

/** While the agent works: three bouncing dots, what it is doing now and for how long, so a quiet
 *  stretch never looks stalled. The clock counts from when you opened the chat or it started. */
function WorkingNow({ step }: { step: string }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.floor((now - start) / 1000);
  const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
  return (
    <div className="working-now" role="status">
      <span className="wdots"><i /><i /><i /></span>
      <span className="wstep">{step}</span>
      <span className="wtime">{took}</span>
    </div>
  );
}

/** What the agent is doing right now: its running step, else "Thinking…". */
function currentStep(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") break;
    for (let j = m.blocks.length - 1; j >= 0; j--) {
      const b = m.blocks[j];
      if (b.kind === "tool" && b.result === undefined) return `${b.name}: ${summarize(b.input) || "working…"}`;
    }
  }
  return "Thinking…";
}

/** A compaction: one divider line; click it to read the summary the agent carries on from. */
function CompactNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="compact-note">
      <button onClick={() => setOpen((x) => !x)} title={open ? "Hide the summary" : "Show the summary it carries on from"}>
        🗜 Conversation compacted · it carries on from a summary {open ? "▴" : "▾"}
      </button>
      {open && <div className="compact-body"><Markdown text={text} /></div>}
    </div>
  );
}

/** One-click answers under the agent's last message: what it asked you to reply, its options, or yes / no. */
function QuickReplies({ text, onReply }: { text: string; onReply: (t: string) => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const replies = suggestReplies(text);
  if (!replies.length) return null;
  return (
    <div className="quick-replies">
      <span className="qr-label">Answer:</span>
      {replies.map((r) => (
        <button key={r.send} className={sent === r.send ? "sent" : ""} disabled={sent !== null} title={`Send "${r.send}"`} onClick={() => { setSent(r.send); onReply(r.send); }}>
          {sent === r.send ? "✓ " : ""}{r.label}
        </button>
      ))}
    </div>
  );
}

export function Conversation({ messages, label, onReply, working }: { messages: Msg[]; label?: string; onReply?: (t: string) => void; working?: boolean }) {
  const seen = new Set<string>();
  const name = label ?? "Claude";
  const all = turns(messages);
  return (
    <>
      {all.map((t, ti) => {
        const first = t[0];
        if (first.compact) return <CompactNote key={first.id} text={first.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("\n\n")} />;
        if (first.role === "user") {
          const text = first.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("\n\n");
          const bus = parseBus(text);
          if (!bus) {
            return (
              <div key={first.id} className="msg user">
                <div className="bubble"><Markdown text={text} /></div>
              </div>
            );
          }
          // A hivey bus delivery: what you typed is your message; other agents' messages are small notes.
          const mine = bus.filter(fromYou);
          const others = bus.filter((m) => !fromYou(m));
          return (
            <div key={first.id} className="msg user bus">
              {others.map((m, i) => <BusNote key={i} m={m} />)}
              {mine.length > 0 && <div className="bubble"><Markdown text={mine.map((m) => m.text).join("\n\n")} /></div>}
            </div>
          );
        }
        // an agent in a pane never streams: its status says it is working on this last turn
        const live = t.some((m) => m.streaming) || (!!working && ti === all.length - 1);
        return (
          <div key={first.id} className="msg assistant">
            <div className="who">
              <span className="avatar">{name[0]?.toUpperCase()}</span>
              <span>{name}</span>
              {live && <span className="live">working</span>}
            </div>
            <div className="body">
              {pieces(t, seen).map((p, i, all) =>
                p.kind === "text" ? (
                  <Markdown key={p.key} text={p.text} streaming={live && i === all.length - 1} />
                ) : (
                  <Run key={p.key} blocks={p.blocks} media={p.media} live={live} />
                ),
              )}
              {live && <span className="cursor" />}
            </div>
            {onReply && !live && ti === all.length - 1 && (
              <QuickReplies key={t[t.length - 1].id} text={t.flatMap((m) => m.blocks).map((b) => (b?.kind === "text" ? b.text : "")).filter(Boolean).slice(-1).join("")} onReply={onReply} />
            )}
          </div>
        );
      })}
      {working && <WorkingNow step={currentStep(messages)} />}
    </>
  );
}
