// superapp's chats as "desks" for the hivey fleet page (~/.hivey/superapp/desks.json): each chat shows
// there as an agent, and as a task once you have written to it.
import type { Msg } from "./claude";

export interface Desk {
  id: string;
  kind: "claude" | "chatgpt";
  chat: string;
  title: string;
  busy: boolean;
  /** Finished a turn you haven't followed up on: "ready for your review" on the Tasks wall. */
  done: boolean;
  session?: string;
  cwd?: string;
  model?: string;
  you_at?: string;
  you_first_at?: string;
  you_said?: string;
  last_activity?: string;
  answer?: string;
}

export interface ClaudeChatLike {
  id: string;
  title: string;
  chat: { messages: Msg[]; sessionId?: string; busy?: boolean };
  settings: { cwd?: string; model?: string };
  youAt?: number;
  youFirstAt?: number;
  youSaid?: string;
  activeAt?: number;
}

export interface CgTurnLike {
  role: "user" | "assistant";
  text: string;
  at?: number;
}

export interface CgChatLike {
  id: string;
  title: string;
  turns: CgTurnLike[];
  busy?: boolean;
  model?: string;
}

const iso = (ms?: number) => (ms ? new Date(ms).toISOString() : undefined);
/** When a chat was created, from its id (`c` + Date.now() in base 36): stands in for "when you asked"
 *  on chats written before messages carried times. */
export function idTime(id: string): number | undefined {
  const t = parseInt(id.slice(1, 9), 36);
  return /^c[0-9a-z]{8}/.test(id) && t > 1.5e12 && t < 4e12 ? t : undefined;
}
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

function lastAnswer(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const text = m.blocks.map((b) => (b && b.kind === "text" ? b.text : "")).filter(Boolean).join("\n");
    if (text) return text;
  }
  return "";
}

export function buildDesks(claude: ClaudeChatLike[], chatgpt: CgChatLike[]): Desk[] {
  const out: Desk[] = [];
  for (const c of claude) {
    const msgs = c.chat.messages;
    if (!msgs.length) continue; // an empty chat is not an agent or a task yet
    out.push({
      id: `superapp/claude/${c.id}`,
      kind: "claude",
      chat: c.id,
      title: c.title,
      busy: !!c.chat.busy,
      done: !c.chat.busy && msgs.length > 0 && msgs[msgs.length - 1].role === "assistant",
      session: c.chat.sessionId,
      cwd: c.settings.cwd,
      model: c.settings.model,
      you_at: iso(c.youAt ?? (msgs.length ? idTime(c.id) : undefined)),
      you_first_at: iso(c.youFirstAt ?? (msgs.length ? idTime(c.id) : undefined)),
      you_said: c.youSaid ? clip(c.youSaid, 400) : undefined,
      last_activity: iso(c.activeAt ?? c.youAt ?? (msgs.length ? idTime(c.id) : undefined)),
      answer: clip(lastAnswer(msgs), 1500) || undefined,
    });
  }
  for (const g of chatgpt) {
    const users = g.turns.filter((t) => t.role === "user");
    const answers = g.turns.filter((t) => t.role === "assistant" && t.text);
    const last = g.turns[g.turns.length - 1];
    if (!users.length) continue; // an empty chat is not an agent or a task yet
    out.push({
      id: `superapp/chatgpt/${g.id}`,
      kind: "chatgpt",
      chat: g.id,
      title: g.title,
      busy: !!g.busy,
      done: !g.busy && last?.role === "assistant",
      model: g.model || undefined,
      you_at: iso(users[users.length - 1]?.at ?? (users.length ? idTime(g.id) : undefined)),
      you_first_at: iso(users[0]?.at ?? (users.length ? idTime(g.id) : undefined)),
      you_said: users.length ? clip(users[users.length - 1].text, 400) : undefined,
      last_activity: iso(last?.at ?? (users.length ? idTime(g.id) : undefined)),
      answer: answers.length ? clip(answers[answers.length - 1].text, 1500) : undefined,
    });
  }
  return out;
}
