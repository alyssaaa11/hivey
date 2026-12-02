// Turns hivey's pane list into agent chats: every Claude (or other agent) pane is one chat,
// whether it is a registered swarm agent or a side chat opened in the same space.
import type { Swarm } from "./api";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Pane {
  pane_id: string;
  workspace_id?: string;
  agent?: string;
  agent_status?: string;
  agent_session?: { value?: string } | null;
  cwd?: string;
  display_agent?: string;
  label?: string;
  terminal_title_stripped?: string;
  tokens?: Record<string, string>;
}

export interface AgentChat {
  id: string; // pane id; "<session>/<pane id>" for an agent of a named hivey session (the fleet's id too)
  /** The pane id in its hivey session (id without the session), when that differs from id. */
  paneId?: string;
  /** The named hivey session it runs in; unset for the default session. */
  hv?: string;
  group: string;
  title: string;
  cwd: string;
  session?: string;
  status: string;
  kind?: string;
  queued: number;
  /** Set for registered agents: messages go through the hivey bus. Side chats get typed into. */
  swarm?: string;
  agentKey?: string;
  main: boolean;
  /** A Claude Code session in a plain terminal, outside hivey: its log is shown, but nothing can be typed into it from here. */
  outside?: boolean;
}

const strip = (s: string) => s.replace(/^[^\p{L}\p{N}]+\s*/u, "").trim();
const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

export function agentChats(panes: Pane[], swarms: Swarm[], hv?: string): AgentChat[] {
  const byPane = new Map<string, { swarm: Swarm; key: string; role: string; queued: number }>();
  for (const s of swarms) for (const a of s.agents) if (a.pane_id) byPane.set(a.pane_id, { swarm: s, key: a.key, role: a.role, queued: a.queued });
  const out: AgentChat[] = [];
  for (const p of panes) {
    const t = p.tokens ?? {};
    const reg = byPane.get(p.pane_id);
    const role = reg?.role ?? t.role;
    if (role === "script") continue;
    // A chat is a pane running an agent, or a registered swarm agent.
    if (!p.agent && !reg && role !== "master" && role !== "worker") continue;
    const title = reg
      ? reg.key
      : t.job || (p.terminal_title_stripped && p.terminal_title_stripped !== "Claude Code" ? p.terminal_title_stripped : "") || p.label || (p.display_agent ? strip(p.display_agent) : "") || `chat ${p.pane_id}`;
    const group = reg?.swarm.slug ?? t.swarm ?? base(p.cwd ?? p.workspace_id ?? "other");
    out.push({
      id: hv ? `${hv}/${p.pane_id}` : p.pane_id,
      ...(hv ? { paneId: p.pane_id, hv } : {}),
      group: hv ? `${group} · ${hv}` : group,
      title,
      cwd: p.cwd ?? reg?.swarm.root ?? "",
      session: p.agent_session?.value || undefined,
      status: p.agent_status ?? "unknown",
      kind: p.agent,
      queued: reg?.queued ?? Number(t.queued ?? 0),
      swarm: reg?.swarm.slug,
      agentKey: reg?.key,
      main: !!reg,
    });
  }
  // Registered agents first in each space, then side chats.
  return out.sort((a, b) => a.group.localeCompare(b.group) || Number(b.main) - Number(a.main) || a.title.localeCompare(b.title));
}
