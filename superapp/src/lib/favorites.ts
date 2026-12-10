// hivey: the ⭐ Favorites bar's logic (the agents you starred on the fleet page), kept pure for tests.
import type { FavAgent } from "./api";

/** What a click on a favorite opens (⚙ Settings → Favorites bar). */
export type FavClick = "chat" | "terminal" | "card";
export const FAV_CLICKS: [FavClick, string][] = [
  ["chat", "💬 Its rich chat in the app"],
  ["terminal", "🖥️ Its terminal"],
  ["card", "🃏 Its card in Agents"],
];
export const FAV_CLICK_KEY = "superapp.favs.click";
export const FAVS_OUT_KEY = "superapp.favsOut.v1";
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

/** One card per starred agent, in the order you starred them; its liveliest session first, as the fleet sorts. */
export function favoriteCards(favorites: string[], agents: FavAgent[]): FavCard[] {
  return favorites.map((name) => {
    const mine = agents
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
