// Turns Claude Code's stream-json events (and session-log lines, which share the shape)
// into chat messages for the renderer. Pure functions: easy to test with recorded fixtures.

export type Block =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; id: string; name: string; input: unknown; result?: string; isError?: boolean };

export interface Msg {
  id: string;
  role: "user" | "assistant";
  blocks: Block[];
  /** Claude Code's summary after a compaction (/compact or auto-compact): shown as a divider, not as your prompt. */
  compact?: boolean;
  streaming?: boolean;
  /** Built from partial stream events; later full `assistant` events only fill in tool inputs. */
  streamed?: boolean;
}

export interface Chat {
  messages: Msg[];
  sessionId?: string;
  costUsd?: number;
  busy?: boolean;
  error?: string;
  /** Tokens in its context after the last reply, and the model's window (from the log's usage). */
  context?: { used: number; window: number };
}

/** The context window of a Claude model: 1M for Opus, Sonnet and Fable (Claude Code's default for
 *  them; sessions here auto-compact near 1M), 200k for Haiku and older models. */
export function contextWindow(model: string): number {
  if (/\[1m\]/i.test(model)) return 1_000_000;
  if (/haiku|claude-3|claude-2/i.test(model)) return 200_000;
  return 1_000_000;
}

/** Tokens a reply's usage puts in the context (prompt incl. cache, plus what it wrote). */
export function contextUsed(u: Any): number {
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  return n(u?.input_tokens) + n(u?.cache_read_input_tokens) + n(u?.cache_creation_input_tokens) + n(u?.output_tokens);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

let counter = 0;
const localId = (p: string) => `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** Shell words of a command (enough for `hivey msg send`: quotes, escapes, $'…', a heredoc). */
function shellWords(cmd: string): string[] {
  const here = cmd.match(/"\$\(cat <<-?\s*'?(\w+)'?\n([\s\S]*?)\n\s*\1\s*\)"/);
  const HD = "\u0000HEREDOC\u0000";
  if (here) cmd = cmd.replace(here[0], HD);
  const out: string[] = [];
  let cur = "";
  let started = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (/\s/.test(c)) {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else if (c === "'" ) {
      const end = cmd.indexOf("'", i + 1);
      cur += cmd.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? cmd.length : end;
      started = true;
    } else if (c === "$" && cmd[i + 1] === "'") {
      let j = i + 2;
      for (; j < cmd.length && cmd[j] !== "'"; j++) {
        if (cmd[j] === "\\" && j + 1 < cmd.length) {
          const n = cmd[++j];
          cur += n === "n" ? "\n" : n === "t" ? "\t" : n;
        } else cur += cmd[j];
      }
      i = j;
      started = true;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        if (cmd[j] === "\\" && '"\\$`'.includes(cmd[j + 1] ?? "")) cur += cmd[++j];
        else cur += cmd[j];
      }
      i = j;
      started = true;
    } else if (c === "\\" && i + 1 < cmd.length) {
      cur += cmd[++i];
      started = true;
    } else if (!started && /[;&|]/.test(c)) {
      out.push(c);
    } else {
      cur += c;
      started = true;
    }
  }
  if (started) out.push(cur);
  return here ? out.map((w) => w.replace(HD, here[2])) : out;
}

/** The text an agent sends the human with `hivey msg send human "…"`, or null. The app shows it
 *  as the agent's reply, so a question asked "on Slack" can be answered in its chat with a click. */
export function messageToHuman(command: string): string | null {
  const words = shellWords(command);
  for (let i = 0; i + 3 < words.length; i++) {
    if (!/(^|\/)hivey$/.test(words[i]) || words[i + 1] !== "msg" || words[i + 2] !== "send") continue;
    const args: string[] = [];
    let to = "";
    for (let j = i + 3; j < words.length && !/^[;&|]$/.test(words[j]); j++) {
      const w = words[j];
      if (w === "--") continue;
      if (["--reply-to", "--swarm", "--from"].includes(w)) j++;
      else if (w.startsWith("--")) continue;
      else if (!to) to = w;
      else args.push(w);
    }
    if ((to === "human" || to === "@human") && args.length) return args.join(" ");
  }
  return null;
}

function toBlocks(content: Any): Block[] {
  if (typeof content === "string") return content ? [{ kind: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Block[] = [];
  for (const b of content) {
    if (b?.type === "text" && b.text) out.push({ kind: "text", text: b.text });
    else if (b?.type === "thinking" && b.thinking) out.push({ kind: "thinking", text: b.thinking });
    else if (b?.type === "tool_use") {
      out.push({ kind: "tool", id: b.id, name: b.name, input: b.input ?? {} });
      const said = b.name === "Bash" && typeof b.input?.command === "string" ? messageToHuman(b.input.command) : null;
      if (said) out.push({ kind: "text", text: said });
    }
  }
  return out;
}

export function toolResultText(content: Any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: Any) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
}

const COMPACT_LEAD = "This session is being continued from a previous conversation";

function summaryText(content: Any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: Any) => (c?.type === "text" ? c.text : "")).filter(Boolean).join("\n\n");
}

/** The summary Claude Code writes into the log after compacting a conversation. */
export function isCompactSummary(ev: Any): boolean {
  return !!ev?.isCompactSummary || summaryText(ev?.message?.content).trimStart().startsWith(COMPACT_LEAD);
}

/** Removes Claude Code's injected wrappers from a user prompt; empty means "don't show it". */
export function cleanUserText(t: string): string {
  return t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    // 🎨 Explain better's note on each prompt you typed while it is on
    .replace(/<hivey-explain>[\s\S]*?<\/hivey-explain>/g, "")
    // a background task (subagent, shell) finishing: a note for the agent, not something you typed
    .replace(/<task-notification>[\s\S]*?(<\/task-notification>|$)/g, "")
    .replace(/<(command-[a-z]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, "")
    .trim();
}

function findTool(messages: Msg[], id: string): Extract<Block, { kind: "tool" }> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    for (const b of messages[i].blocks) if (b.kind === "tool" && b.id === id) return b;
  }
  return undefined;
}

/** Applies one event and returns a new Chat (messages copied so React sees the change). */
export function applyEvent(chat: Chat, ev: Any): Chat {
  if (!ev || typeof ev !== "object") return chat;
  const messages = chat.messages.slice();
  const next: Chat = { ...chat, messages };
  const replaceLast = (pred: (m: Msg) => boolean, f: (m: Msg) => Msg): boolean => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (pred(messages[i])) {
        messages[i] = f(messages[i]);
        return true;
      }
    }
    return false;
  };

  switch (ev.type) {
    case "system":
      if (ev.subtype === "init" && ev.session_id) next.sessionId = ev.session_id;
      return next;

    case "stream_event": {
      const e = ev.event ?? {};
      if (e.type === "message_start") {
        messages.push({ id: e.message?.id ?? localId("a"), role: "assistant", blocks: [], streaming: true, streamed: true });
      } else if (e.type === "content_block_start") {
        const cb = e.content_block ?? {};
        replaceLast(
          (m) => !!m.streaming,
          (m) => {
            const blocks = m.blocks.slice();
            if (cb.type === "text") blocks[e.index] = { kind: "text", text: cb.text ?? "" };
            else if (cb.type === "thinking") blocks[e.index] = { kind: "thinking", text: cb.thinking ?? "" };
            else if (cb.type === "tool_use") blocks[e.index] = { kind: "tool", id: cb.id, name: cb.name, input: {} };
            return { ...m, blocks };
          },
        );
      } else if (e.type === "content_block_delta") {
        const d = e.delta ?? {};
        replaceLast(
          (m) => !!m.streaming,
          (m) => {
            const blocks = m.blocks.slice();
            const b = blocks[e.index];
            if (b && (b.kind === "text" || b.kind === "thinking")) {
              const add = d.type === "text_delta" ? d.text : d.type === "thinking_delta" ? d.thinking : "";
              if (add) blocks[e.index] = { ...b, text: b.text + add };
            }
            return { ...m, blocks };
          },
        );
      } else if (e.type === "message_stop") {
        replaceLast((m) => !!m.streaming, (m) => ({ ...m, streaming: false }));
      }
      return next;
    }

    case "assistant": {
      const m = ev.message ?? {};
      if (m.usage && !ev.isSidechain && typeof m.model === "string" && m.model !== "<synthetic>") {
        const used = contextUsed(m.usage);
        if (used > 0) next.context = { used, window: contextWindow(m.model) };
      }
      const blocks = toBlocks(m.content);
      const id = m.id ?? localId("a");
      const found = replaceLast(
        (x) => x.id === id,
        (x) => {
          if (x.streamed) {
            // Partials already drew the text; take full tool inputs from here.
            const merged = x.blocks.map((b) => {
              if (b?.kind !== "tool") return b;
              const full = blocks.find((n) => n.kind === "tool" && n.id === b.id);
              return full ? { ...full, result: b.result, isError: b.isError } : b;
            });
            for (const n of blocks) {
              if (n.kind === "tool" && !merged.some((b) => b?.kind === "tool" && b.id === n.id)) merged.push(n);
            }
            return { ...x, blocks: merged };
          }
          // Session logs write one line per content block with the same message id.
          const add = blocks.filter((n) => n.kind !== "tool" || !x.blocks.some((b) => b.kind === "tool" && b.id === n.id));
          return { ...x, blocks: [...x.blocks, ...add] };
        },
      );
      if (!found && blocks.length) messages.push({ id, role: "assistant", blocks });
      return next;
    }

    case "user": {
      if (ev.isMeta) return next;
      const content = ev.message?.content;
      if (isCompactSummary(ev)) {
        messages.push({ id: ev.uuid ?? localId("u"), role: "user", compact: true, blocks: [{ kind: "text", text: summaryText(content) }] });
        return next;
      }
      if (typeof content === "string") {
        const t = cleanUserText(content);
        if (t) messages.push({ id: ev.uuid ?? localId("u"), role: "user", blocks: [{ kind: "text", text: t }] });
        return next;
      }
      if (!Array.isArray(content)) return next;
      const texts: string[] = [];
      for (const c of content) {
        if (c?.type === "tool_result") {
          const tool = findTool(messages, c.tool_use_id);
          if (tool) {
            // Blocks are shared by reference with older message copies; replace the owner message.
            const result = toolResultText(c.content);
            replaceLast(
              (m) => m.blocks.includes(tool),
              (m) => ({ ...m, blocks: m.blocks.map((b) => (b === tool ? { ...tool, result, isError: !!c.is_error } : b)) }),
            );
          }
        } else if (c?.type === "text" && c.text) {
          const t = cleanUserText(c.text);
          if (t) texts.push(t);
        }
      }
      if (texts.length) messages.push({ id: ev.uuid ?? localId("u"), role: "user", blocks: [{ kind: "text", text: texts.join("\n\n") }] });
      return next;
    }

    case "result":
      if (ev.session_id) next.sessionId = ev.session_id;
      if (typeof ev.total_cost_usd === "number") next.costUsd = (chat.costUsd ?? 0) + ev.total_cost_usd;
      next.busy = false;
      if (ev.is_error) next.error = typeof ev.result === "string" ? ev.result : "Claude reported an error";
      replaceLast((m) => !!m.streaming, (m) => ({ ...m, streaming: false }));
      return next;

    default:
      return next;
  }
}

export function applyLines(chat: Chat, lines: string[]): Chat {
  let c = chat;
  for (const l of lines) {
    try {
      c = applyEvent(c, JSON.parse(l));
    } catch {
      // A non-JSON line (a warning) is not part of the conversation.
    }
  }
  return c;
}

export function userMessage(text: string): Msg {
  return { id: localId("u"), role: "user", blocks: [{ kind: "text", text }] };
}
