// hivey: the ⭐ Favorites bar in its own window (index.html?favs=1): the agents you starred on the fleet
// page, always on top, to switch between today's agents. A click goes to the app's main window, which
// opens it as ⚙ Settings → Favorites bar says (rich chat, terminal or its card).
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { api } from "./lib/api";
import { favoriteCards, markOpened, REPORT_SEEN_KEY, REPORT_SEEN_V1_KEY, reportsOf, seenEntry, taskOf, tone, TONE_LABEL, unreadReports, type FavCard, type FavHow, type Report, type ReportsSeen } from "./lib/favorites";

const TONE_RGB: Record<string, string> = { working: "74 222 128", needs: "250 204 21", done: "56 189 248", idle: "148 163 184", closed: "139 92 246" };

export interface FavOpen {
  name: string;
  agent: FavCard["top"];
  /** a card button's choice (hover 💬 🖥️ 🃏, or ⓘ Details); without it the main window uses the Settings choice */
  how?: FavHow;
  /** from the 📋 Tasks bar: its card is the one on the Tasks page */
  tasks?: boolean;
  /** 📊: the report (a path in its wiki) that its Details opens on */
  report?: string;
}

/** tasks: the 📋 Tasks bar (index.html?favs=tasks): each favorite's current task instead of its state. */
export function FavBarApp({ tasks = false }: { tasks?: boolean }) {
  // ⇅ / ⇆ on its head: a row of cards (horizontal) or a column (vertical), kept per bar
  const layoutKey = `superapp.favLayout.${tasks ? "tasks" : "agents"}`;
  const [vert, setVert] = useState(() => localStorage.getItem(layoutKey) === "vertical");
  const flip = async () => {
    const v = !vert;
    setVert(v);
    localStorage.setItem(layoutKey, v ? "vertical" : "horizontal");
    try {  // reshape the window: the old width becomes the column's height, and back
      const w = getCurrentWindow(), f = await w.scaleFactor(), sz = (await w.innerSize()).toLogical(f);
      await w.setSize(v ? new LogicalSize(tasks ? 310 : 250, Math.max(320, Math.min(900, sz.width))) : new LogicalSize(Math.max(420, Math.min(1600, sz.height + 200)), 104));
    } catch (e) {
      api.uiLog(`favorites bar: could not resize: ${e}`);
    }
  };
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
  // ★ on a card: unstar it (the fleet page's star and Favorites row follow on their next poll)
  const unstar = (name: string) => {
    setCards((cs) => cs?.filter((x) => x.name !== name) ?? cs);
    api.fleetFavorites()
      .then((j) => api.fleetSettings({ favorites: (j.favorites ?? []).filter((n) => n !== name) }))
      .then((r) => { if (r?.error) throw new Error(r.error); })
      .catch((e) => { api.uiLog(`favorites bar: could not unstar ${name}: ${e}`); load(); });
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [load]);
  // 📊 its reports: bright while one is unread, opening the newest unread (kept per favorite and report)
  const readJson = <T,>(key: string): T => {
    try { return JSON.parse(localStorage.getItem(key) || "{}") || ({} as T); } catch { return {} as T; }
  };
  const [seen, setSeen] = useState<Record<string, ReportsSeen>>(() => readJson(REPORT_SEEN_KEY));
  const [seenV1] = useState<Record<string, string>>(() => readJson(REPORT_SEEN_V1_KEY));
  const openReport = (c: FavCard, reports: Report[], r: Report) => {
    const next = { ...seen, [c.name]: markOpened(reports, seenEntry(seen, seenV1, c.name, reports), r) };
    setSeen(next);
    localStorage.setItem(REPORT_SEEN_KEY, JSON.stringify(next));
    open(c, "details", r.path);
  };
  const open = (c: FavCard, how?: FavHow, report?: string) => {
    const msg: FavOpen = { name: c.name, agent: c.top, how, tasks, report };
    emitTo("main", "favs-open", msg).catch((e) => api.uiLog(`favorites bar: ${e}`));
  };
  return (
    <div className={`favbar${tasks ? " tasks" : ""}${vert ? " vert" : ""}`}>
      <div className="favbar-head" title={tasks ? "What your ⭐ favorite agents are on: star or unstar them on their cards in Agents or Tasks" : "Your ⭐ favorite agents: star or unstar them on their cards in Agents"}>
        <svg className="favbar-logo" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="9" fill="#9befc8" /><path d="M10 9h7v9h6V9h7v23h-7V22h-6v10h-7z" fill="#122319" /></svg>
        <span>{tasks ? "📋" : "⭐"}</span>
        <button className="favbar-flip" onClick={flip} title={vert ? "Lay the cards out in a row (horizontal)" : "Stack the cards in a column (vertical)"}>{vert ? "⇆" : "⇅"}</button>
      </div>
      <div className="favbar-row">
        {!cards && !err && <span className="muted small">reading your favorites…</span>}
        {err && !cards && <span className="muted small">{err}</span>}
        {cards && cards.length === 0 && <span className="muted small">No favorites yet: click ☆ on an agent's card in Agents.</span>}
        {cards?.map((c) => {
          const t = c.top ? tone(c.top) : "closed";
          const task = tasks && c.top ? taskOf(c.top) : null;
          const reports = reportsOf(c.top);
          const unread = unreadReports(reports, seenEntry(seen, seenV1, c.name, reports));
          const rep = unread[0] ?? reports[0] ?? null;
          const fresh = unread.length > 0;
          // room on the status line for the buttons at the bottom right (★, ⓘ, 📊)
          const btns = 1 + (c.top ? 1 : 0) + (rep ? 1 : 0);
          return (
            <div key={c.name} className={`favcard ${t}${c.top ? "" : " off"}`} style={{ "--tc": TONE_RGB[t], "--btns": `${btns * 22 + 4}px` } as CSSProperties}
              title={task ? `${c.name}: ${task.title}` : `${c.name}${c.top?.bubble ? `: ${c.top.bubble}` : ""}`} onClick={() => open(c)}>
              <span className="favcard-ic">{c.top?.emoji || "🤖"}</span>
              <span className="favcard-body">
                {task && <span className="favcard-tw">{c.name}</span>}
                <span className="favcard-nm">{task ? task.title : c.name}{!task && c.sessions > 1 && <i> ×{c.sessions}</i>}</span>
                <span className="favcard-st"><b />{task ? task.label : c.top ? (c.top.stopped ? "Stopped" : c.top.hibernated ? "Hibernated" : TONE_LABEL[t]) : "Not running"}</span>
              </span>
              {rep && <button className={`favcard-rep${fresh ? " fresh" : ""}`}
                title={`${fresh ? (unread.length > 1 ? `${unread.length} new reports, newest first:\n${unread.map((r) => `• ${r.title}`).join("\n")}\nOpen` : `New report: ${rep.title}. Open`) : `Latest report: ${rep.title}. Open`}${rep.at ? ` (${new Date(rep.at).toLocaleString()})` : ""} it in the app`}
                onClick={(e) => { e.stopPropagation(); openReport(c, reports, rep); }}>📊{unread.length > 1 && <span className="favcard-rep-n">{unread.length}</span>}</button>}
              {c.top && <button className="favcard-info" title="Its details: latest reports, wiki and log" onClick={(e) => { e.stopPropagation(); open(c, "details"); }}>ⓘ</button>}
              <button className="favcard-star" title="Remove from Favorites" onClick={(e) => { e.stopPropagation(); unstar(c.name); }}>★</button>
              <span className="favcard-acts" onClick={(e) => e.stopPropagation()}>
                <button title="Open its rich chat in the app" onClick={() => open(c, "chat")}>💬</button>
                {!c.top?.superapp && <button title="Open its terminal" onClick={() => open(c, "terminal")}>🖥️</button>}
                <button title={tasks ? "Show its task card in Tasks" : "Show its card in Agents"} onClick={() => open(c, "card")}>🃏</button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
