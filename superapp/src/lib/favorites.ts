// hivey: the ⭐ Favorites bar's logic (the agents you starred on the fleet page), kept pure for tests.
import type { FavAgent } from "./api";

/** What a click on a favorite opens (⚙ Settings → Favorites bar). */
export type FavClick = "chat" | "terminal" | "card";
export const FAV_CLICKS: [FavClick, string][] = [
  ["chat", "💬 Its rich chat in the app"],
  ["terminal", "🖥️ Its terminal"],
  ["card", "🃏 Its card in Agents"],
];
/** What a card's own button opens: a FavClick, or ⓘ its Details (reports, last report, wiki, log). */
export type FavHow = FavClick | "details";
export const FAV_CLICK_KEY = "superapp.favs.click";
export const FAVS_OUT_KEY = "superapp.favsOut.v1";
/** the 📋 Tasks bar (each favorite's current task) is open */
export const FAVTASKS_OUT_KEY = "superapp.favTasksOut.v1";
export const loadFavClick = (): FavClick => {
  const v = localStorage.getItem(FAV_CLICK_KEY);
  return v === "terminal" || v === "card" ? v : "chat";
};

/** The fleet's agent name without its session part: "x-content · session 2" → "x-content". */
export const baseName = (a: { name: string }) => a.name.split(" · ")[0];

/** The fleet's tones (fleet.js tone()). */
export type Tone = "needs" | "working" | "done" | "idle" | "closed";
export function tone(a: FavAgent): Tone {
  if (a.asleep) return "closed";
  if (a.hibernated) return "idle";
  if (a.status === "blocked" || a.needs_you) return "needs";
  return a.status === "working" ? "working" : a.status === "done" ? "done" : "idle";
}
export const TONE_LABEL: Record<Tone, string> = { working: "Running", needs: "Needs you", done: "Done", idle: "Idle", closed: "Closed" };
const ORDER: Record<Tone, number> = { needs: 0, working: 1, done: 2, idle: 3, closed: 4 };

export interface FavCard {
  name: string;
  /** its liveliest session (the one the fleet's Favorites row shows), or null when none runs now */
  top: FavAgent | null;
  sessions: number;
}

/** The names the fleet page shows (fleet.js renderAll): the same agent in more than one hivey session gets
 * its named session's name added ("ceo · jose" next to the default session's "ceo"). */
export function fleetNamed(agents: FavAgent[]): FavAgent[] {
  const named = (a: FavAgent) => !!a.hv_session && a.hv_session !== "default";
  const sessionsOf = new Map<string, Set<string>>();
  agents.forEach((a) => sessionsOf.set(baseName(a), new Set([...(sessionsOf.get(baseName(a)) ?? []), a.hv_session || "default"])));
  return agents.map((a) => (named(a) && sessionsOf.get(baseName(a))!.size > 1 ? { ...a, name: `${a.name} · ${a.hv_session}` } : a));
}

/** One card per starred session, in the order you starred them (fleet.js isFav). A star is a session's full
 * name ("x-content · session 2"); an older star by the agent's name alone, while no session is called exactly
 * that, covers its sessions as one card, its liveliest session first, as the fleet sorts. */
export function favoriteCards(favorites: string[], agents: FavAgent[]): FavCard[] {
  const all = fleetNamed(agents);
  return favorites.map((name) => {
    const exact = all.find((a) => a.name === name);
    if (exact) return { name, top: exact, sessions: 1 };
    const mine = all
      .filter((a) => a.role !== "member" && baseName(a) === name)
      .sort((x, y) => ORDER[tone(x)] - ORDER[tone(y)] || x.name.localeCompare(y.name));
    return { name, top: mine[0] ?? null, sessions: mine.length };
  });
}

/** The fleet page's own "open in the app" message for an agent (fleet.js openInApp), or null when it has
 * no chat to open (stopped, asleep, no pane). */
export function chatAsk(a: FavAgent): Record<string, unknown> | null {
  if (a.superapp) return { hivey: "open-chat", kind: a.superapp.kind, chat: a.superapp.chat };
  if (a.outside && a.session && a.cli_id === "claude" && !a.asleep) {
    return { hivey: "open-outside", id: a.id, session: a.session, cwd: a.cwd, name: a.name, status: a.status, details: false };
  }
  if (!a.pane || a.asleep || a.outside || a.stopped) return null;
  const hv = a.hv_session && a.hv_session !== "default" ? a.hv_session : undefined;
  return { hivey: "open-agent", pane: a.pane, name: a.name, details: false, ...(hv ? { hvSession: hv } : {}) };
}

/** ⓘ on a favorite: its chat with Details beside it, or null when it has no chat to sit beside
 *  (an app chat, a stopped or asleep agent): then Details opens in its own window.
 *  report: a wiki page (its path in the wiki) that Details opens on. */
export function detailsAsk(a: FavAgent, report?: string): Record<string, unknown> | null {
  const ask = chatAsk(a);
  return ask && ask.hivey !== "open-chat" ? { ...ask, details: true, ...(report ? { report } : {}) } : null;
}

/** A wiki page that is a report: in a reports/daily/briefs folder, a raw/ report, or a merged research report. */
export const isReport = (path: string) => /(^|\/)(reports?|daily|briefs?|raw)\//i.test(path) || /(^|\/)merged\.md$/i.test(path);

export interface Report { path: string; title: string; at: string }
/** Its reports, newest first: the fleet's own reports list (wiki.reports) and any report among its newest
 *  pages (wiki.recent, from a fleet that has no reports list yet), once each. */
export function reportsOf(a: FavAgent | null): Report[] {
  const byPath = new Map<string, Report>();
  for (const r of [...(a?.wiki?.reports ?? []), ...(a?.wiki?.recent ?? [])]) {
    if (!r || typeof r.path !== "string" || !isReport(r.path) || byPath.has(r.path)) continue;
    byPath.set(r.path, { path: r.path, title: r.title || r.path, at: r.at || "" });
  }
  return [...byPath.values()].sort((x, y) => (y.at > x.at ? 1 : y.at < x.at ? -1 : 0));
}
/** Its newest report, or null. */
export const latestReport = (a: FavAgent | null): Report | null => reportsOf(a)[0] ?? null;

/** 📊 on a favorite: which of its reports you opened (favorite name → this). One report changing doesn't
 *  hide another: an agent that writes a report and then links it from its daily report changes both. */
export const REPORT_SEEN_KEY = "superapp.favs.reportSeen.v2";
/** The first version kept only the time of the one report opened last (favorite name → time). */
export const REPORT_SEEN_V1_KEY = "superapp.favs.reportSeen.v1";
export interface ReportsSeen {
  /** reports changed at or before this count as read */
  since: string;
  /** each report opened since then: its path → its time when opened (it is unread again if it changes) */
  opened: Record<string, string>;
}

/** An hour before a report's time: reports written together (a report, then the daily report linking it)
 *  land within minutes of each other, and none of them should hide the others. */
const hourBefore = (at: string) => {
  const t = Date.parse(at);
  return Number.isFinite(t) ? new Date(t - 3600_000).toISOString().replace(".000Z", "+00:00") : "";
};

/** A first-version entry (the time of the report it opened): that report is read, reports from the hour
 *  before it are not (they may never have been shown: the button only offered the newest), older ones are. */
export function fromV1(at: string, reports: Report[]): ReportsSeen {
  return { since: hourBefore(at), opened: Object.fromEntries(reports.filter((r) => r.at === at).map((r) => [r.path, r.at])) };
}

/** A favorite never opened: its newest report and those from the hour before it count as new. */
const firstSeen = (reports: Report[]): ReportsSeen => ({ since: reports[0] ? hourBefore(reports[0].at) : "", opened: {} });

/** The ones you have not opened, newest first. */
export function unreadReports(reports: Report[], seen: ReportsSeen | undefined): Report[] {
  const s = seen ?? firstSeen(reports);
  return reports.filter((r) => r.at > s.since && !(s.opened[r.path] && s.opened[r.path] >= r.at));
}

/** After opening r: it is read; once none is left unread the entry shrinks to a single time. */
export function markOpened(reports: Report[], seen: ReportsSeen | undefined, r: Report): ReportsSeen {
  const s = seen ?? firstSeen(reports);
  const next = { since: s.since, opened: { ...s.opened, [r.path]: r.at } };
  if (unreadReports(reports, next).length) return next;
  const newest = reports.reduce((m, x) => (x.at > m ? x.at : m), s.since);
  return { since: newest, opened: {} };
}

/** A favorite's entry: the one stored, else one made from the first version's time, else none. */
export function seenEntry(v2: Record<string, ReportsSeen>, v1: Record<string, string>, name: string, reports: Report[]): ReportsSeen | undefined {
  const e = v2[name];
  if (e && typeof e.since === "string" && e.opened && typeof e.opened === "object") return e;
  return typeof v1[name] === "string" ? fromV1(v1[name], reports) : undefined;
}

// ---------- the 📋 Tasks bar: each favorite's current task (fleet.js taskTitle / taskLabel) ----------

/** When, as the fleet's Tasks page says it: "14:05" today, "Tue 14:05" this week, else "Dec 3". */
export function taskWhen(iso: string | undefined, now = new Date()): string {
  const d = new Date(iso || "");
  if (!iso || isNaN(d.getTime())) return "";
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return hm;
  if (now.getTime() - d.getTime() < 6 * 86400e3) return d.toLocaleDateString([], { weekday: "short" }) + " " + hm;
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export interface FavTask {
  /** the task in a few words */
  title: string;
  /** "✅ Finished · 14:05", or its state and when you asked: "Running · 13:50" */
  label: string;
  finished: boolean;
}

/** The task an agent is on, or last finished, as its card on the fleet's Tasks page shows it. */
export function taskOf(a: FavAgent, now = new Date()): FavTask {
  // you asked it since its last activity (6 h slack): the task is yours
  const mine = !!a.you_at && Date.parse(a.you_at) >= Date.parse(a.last_activity || "") - 6 * 3600e3;
  const fin = a.task_log?.done_at;
  // a finish older than your latest request belongs to the task before it (5 s slack)
  const doneAt = fin && !(mine && Date.parse(fin) < Date.parse(a.you_at || "") - 5e3) ? fin : null;
  const title = (doneAt || !fin ? a.task_log?.title : null) || (mine && a.task) || a.job || baseName(a);
  const t = tone(a);
  const finished = !!doneAt && !a.asleep && !a.hibernated && a.status !== "working" && t !== "needs";
  if (finished) return { title, label: `✅ Finished · ${taskWhen(doneAt!, now)}`, finished };
  const state = a.stopped ? "Stopped" : a.hibernated ? "Hibernated" : TONE_LABEL[t];
  const when = taskWhen(mine ? a.you_at : a.last_activity, now);
  return { title, label: when ? `${state} · ${when}` : state, finished };
}
