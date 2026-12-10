// hivey: the menu's Claude Code usage bar, kept pure for tests.
import type { UsageWindow } from "./api";

/** ⚙ Settings → Claude Code usage: show the bar at the top of the menu (on unless turned off). */
export const USAGE_BAR_KEY = "superapp.usageBar.v1";
export const loadUsageBar = () => localStorage.getItem(USAGE_BAR_KEY) !== "0";

export type UsageLevel = "green" | "yellow" | "red";
/** red under 10% left, yellow under 30%, green otherwise */
export const usageLevel = (left: number): UsageLevel => (left < 10 ? "red" : left < 30 ? "yellow" : "green");

export interface UsageRow { label: string; left: number; level: UsageLevel; resets: string }

/** When a window resets: "19:00" today, "Thu 19:00" this week, "in 2 h" style is left to the tooltip. */
export function resetText(at: number, now: Date): string {
  const d = new Date(at * 1000);
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? hm : `${d.toLocaleDateString([], { weekday: "short" })} ${hm}`;
}

/** One row per window; a window whose reset time has passed is full again (the cache is from before it). */
export function usageRow(label: string, w: UsageWindow | undefined, now: Date): UsageRow | null {
  if (!w || typeof w.used_percentage !== "number") return null;
  const reset = typeof w.resets_at === "number" && w.resets_at * 1000 <= now.getTime();
  const left = reset ? 100 : Math.max(0, Math.min(100, Math.round(100 - w.used_percentage)));
  return { label, left, level: usageLevel(left), resets: reset ? "reset" : w.resets_at ? resetText(w.resets_at, now) : "" };
}
