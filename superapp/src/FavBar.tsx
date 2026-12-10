// hivey: the ⭐ Favorites bar in its own window (index.html?favs=1): the agents you starred on the fleet
// page, always on top, to switch between today's agents. A click goes to the app's main window, which
// opens it as ⚙ Settings → Favorites bar says (rich chat, terminal or its card).
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { api } from "./lib/api";
import { favoriteCards, tone, TONE_LABEL, type FavCard, type FavClick } from "./lib/favorites";

const TONE_RGB: Record<string, string> = { working: "74 222 128", needs: "250 204 21", done: "56 189 248", idle: "148 163 184", closed: "139 92 246" };

export interface FavOpen {
  name: string;
  agent: FavCard["top"];
  /** a hover button's choice; without it the main window uses the Settings choice */
  how?: FavClick;
}

export function FavBarApp() {
  const [cards, setCards] = useState<FavCard[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api.fleetFavorites().then(
      (j) => {
        setCards(favoriteCards(Array.isArray(j.favorites) ? j.favorites : [], j.agents));
        setErr(null);
      },
      (e) => setErr(String(e)),
    );
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [load]);
  const open = (c: FavCard, how?: FavClick) => {
    const msg: FavOpen = { name: c.name, agent: c.top, how };
    emitTo("main", "favs-open", msg).catch((e) => api.uiLog(`favorites bar: ${e}`));
  };
  return (
    <div className="favbar">
      <div className="favbar-head" title="Your ⭐ favorite agents: star or unstar them on their cards in Agents">⭐</div>
      <div className="favbar-row">
        {!cards && !err && <span className="muted small">reading your favorites…</span>}
        {err && !cards && <span className="muted small">{err}</span>}
        {cards && cards.length === 0 && <span className="muted small">No favorites yet: click ☆ on an agent's card in Agents.</span>}
        {cards?.map((c) => {
          const t = c.top ? tone(c.top) : "closed";
          return (
            <div key={c.name} className={`favcard ${t}${c.top ? "" : " off"}`} style={{ "--tc": TONE_RGB[t] } as CSSProperties}
              title={`${c.name}${c.top?.bubble ? `: ${c.top.bubble}` : ""}`} onClick={() => open(c)}>
              <span className="favcard-ic">{c.top?.emoji || "🤖"}</span>
              <span className="favcard-body">
                <span className="favcard-nm">{c.name}{c.sessions > 1 && <i> ×{c.sessions}</i>}</span>
                <span className="favcard-st"><b />{c.top ? (c.top.stopped ? "Stopped" : c.top.hibernated ? "Hibernated" : TONE_LABEL[t]) : "Not running"}</span>
              </span>
              <span className="favcard-acts" onClick={(e) => e.stopPropagation()}>
                <button title="Open its rich chat in the app" onClick={() => open(c, "chat")}>💬</button>
                {!c.top?.superapp && <button title="Open its terminal" onClick={() => open(c, "terminal")}>🖥️</button>}
                <button title="Show its card in Agents" onClick={() => open(c, "card")}>🃏</button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
