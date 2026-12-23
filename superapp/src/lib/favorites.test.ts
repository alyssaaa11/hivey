import { describe, expect, it } from "vitest";
import { chatAsk, detailsAsk, favoriteCards, fromV1, isReport, latestReport, markOpened, reportsOf, seenEntry, taskOf, tone, unreadReports } from "./favorites";
import type { FavAgent } from "./api";

const a = (o: Partial<FavAgent>): FavAgent => ({ id: o.name ?? "x", name: "x", ...o });

describe("favoriteCards", () => {
  it("keeps the starred order and picks the liveliest session", () => {
    const agents = [
      a({ id: "1", name: "x-content · session 1", status: "idle", pane: "p1" }),
      a({ id: "2", name: "x-content · session 2", status: "working", pane: "p2" }),
      a({ id: "3", name: "hivey", status: "blocked", pane: "p3" }),
      a({ id: "4", name: "x-content · w", role: "member", status: "blocked" }),
    ];
    const cards = favoriteCards(["x-content", "hivey", "gone"], agents);
    expect(cards.map((c) => [c.name, c.top?.id ?? null, c.sessions])).toEqual([
      ["x-content", "2", 2],
      ["hivey", "3", 1],
      ["gone", null, 0],
    ]);
    expect(tone(cards[1].top!)).toBe("needs");
  });

  it("gives a starred session its own card, apart from its agent's other sessions", () => {
    const agents = [
      a({ id: "1", name: "x-content", status: "idle", pane: "p1" }),
      a({ id: "2", name: "x-content · session 2", status: "working", pane: "p2" }),
    ];
    const cards = favoriteCards(["x-content", "x-content · session 2"], agents);
    expect(cards.map((c) => [c.name, c.top?.id, c.sessions])).toEqual([
      ["x-content", "1", 1],
      ["x-content · session 2", "2", 1],
    ]);
  });

  it("names a session the way the fleet does when the agent is in two hivey sessions", () => {
    const agents = [a({ id: "1", name: "ceo", pane: "p1" }), a({ id: "2", name: "ceo", hv_session: "jose", pane: "p2" })];
    expect(favoriteCards(["ceo · jose"], agents)[0].top?.id).toBe("2");
  });
});

describe("chatAsk", () => {
  it("opens a hivey pane, through its named session", () => {
    expect(chatAsk(a({ pane: "w:p1", hv_session: "work" }))).toEqual({ hivey: "open-agent", pane: "w:p1", name: "x", details: false, hvSession: "work" });
    expect(chatAsk(a({ pane: "w:p1", hv_session: "default" }))).not.toHaveProperty("hvSession");
  });
  it("opens app chats and outside sessions, and nothing for a stopped agent", () => {
    expect(chatAsk(a({ superapp: { kind: "claude", chat: "c1" } }))).toMatchObject({ hivey: "open-chat", chat: "c1" });
    expect(chatAsk(a({ outside: true, session: "s", cli_id: "claude", cwd: "~" }))).toMatchObject({ hivey: "open-outside" });
    expect(chatAsk(a({ pane: "p", stopped: true }))).toBeNull();
    expect(chatAsk(a({ pane: "p", asleep: true }))).toBeNull();
  });
});

describe("taskOf", () => {
  const now = new Date("2026-12-10T15:00:00");
  it("a logged, finished task says so", () => {
    const t = taskOf(a({ status: "done", you_at: "2026-12-10T13:00:00", last_activity: "2026-12-10T14:00:00", task_log: { title: "Fix login", done_at: "2026-12-10T14:00:00" } }), now);
    expect(t.title).toBe("Fix login");
    expect(t.finished).toBe(true);
    expect(t.label).toMatch(/^✅ Finished · /);
  });
  it("a new request after the finish is the open task: the model's words and its state", () => {
    const t = taskOf(a({ status: "working", you_at: "2026-12-10T14:30:00", last_activity: "2026-12-10T14:31:00", task: "Add dark mode", task_log: { title: "Fix login", done_at: "2026-12-10T14:00:00" } }), now);
    expect(t.title).toBe("Add dark mode");
    expect(t.finished).toBe(false);
    expect(t.label).toMatch(/^Running · /);
  });
  it("no task words: its job, else its name", () => {
    expect(taskOf(a({ name: "x-content · s2", job: "Drafting posts" }), now).title).toBe("Drafting posts");
    expect(taskOf(a({ name: "x-content · s2" }), now).title).toBe("x-content");
  });
});

describe("ⓘ details and 📊 reports", () => {
  it("opens Details beside a chat it can open, else in its own window", () => {
    expect(detailsAsk(a({ id: "1", pane: "p1", status: "idle" }), "wiki/reports/x.md")).toEqual({ hivey: "open-agent", pane: "p1", name: "x", details: true, report: "wiki/reports/x.md" });
    expect(detailsAsk(a({ id: "1", pane: "p1" }))).toEqual({ hivey: "open-agent", pane: "p1", name: "x", details: true });
    expect(detailsAsk(a({ id: "o", outside: true, session: "s", cli_id: "claude", cwd: "/w" }))).toMatchObject({ hivey: "open-outside", details: true });
    expect(detailsAsk(a({ id: "c", superapp: { kind: "claude", chat: "c1" } }))).toBeNull();
    expect(detailsAsk(a({ id: "s", pane: "p", stopped: true }))).toBeNull();
  });

  it("picks the newest report, not a page that only mentions reports", () => {
    expect(isReport("wiki/reports/2026-12-20.md")).toBe(true);
    expect(isReport("reports/2026-12-20-nothing-new.md")).toBe(true);
    expect(isReport("raw/2026-12-01-report.md")).toBe(true);
    expect(isReport("research/topic/merged.md")).toBe(true);
    expect(isReport("wiki/content/pitch-evidence-agent-reports.md")).toBe(false);
    const ag = a({ wiki: { recent: [
      { path: "wiki/content/notes.md", title: "notes", at: "2026-12-20T09:00:00+00:00" },
      { path: "reports/2026-12-19.md", title: "19", at: "2026-12-19T07:00:00+00:00" },
      { path: "reports/2026-12-20.md", title: "20", at: "2026-12-20T07:00:00+00:00" },
    ] } });
    expect(latestReport(ag)).toEqual({ path: "reports/2026-12-20.md", title: "20", at: "2026-12-20T07:00:00+00:00" });
    expect(latestReport(a({}))).toBeNull();
    expect(latestReport(null)).toBeNull();
  });

  it("reads the fleet's own reports list and its newest pages, once each", () => {
    const ag = a({ wiki: {
      recent: [{ path: "wiki/ideas/x.md", title: "x", at: "2026-12-20T13:35:57+00:00" }, { path: "wiki/reports/b.md", title: "b", at: "2026-12-20T13:00:00+00:00" }],
      reports: [{ path: "wiki/reports/b.md", title: "b", at: "2026-12-20T13:00:00+00:00" }, { path: "wiki/reports/a.md", title: "a", at: "2026-12-19T05:00:00+00:00" }],
    } });
    expect(reportsOf(ag).map((r) => r.path)).toEqual(["wiki/reports/b.md", "wiki/reports/a.md"]);
  });

  // ceo on 2026-12-20: Codex wrote the newsletter report, then linked it from the daily report 13 s later.
  // 📊 opened the daily one and the first version then took the newsletter report as read.
  const daily = { path: "wiki/reports/2026-12-20.md", title: "Daily CEO report", at: "2026-12-20T13:35:54+00:00" };
  const news = { path: "wiki/reports/2026-12-20-2027-ai-agent-newsletters.md", title: "2027 forecasts", at: "2026-12-20T13:35:41+00:00" };
  const old = { path: "wiki/reports/2026-12-19.md", title: "Daily 19", at: "2026-12-19T05:15:25+00:00" };
  const ceo = [daily, news, old];

  it("keeps a report unread when another one changed after it", () => {
    expect(unreadReports(ceo, undefined)).toEqual([daily, news]);  // never opened: the newest and its hour are new
    const s1 = markOpened(ceo, undefined, daily);
    expect(unreadReports(ceo, s1)).toEqual([news]);
    const s2 = markOpened(ceo, s1, news);
    expect(unreadReports(ceo, s2)).toEqual([]);
    expect(s2).toEqual({ since: daily.at, opened: {} });  // all read: back to one time
    expect(unreadReports(ceo, s2)).toEqual([]);
    const edited = { ...news, at: "2026-12-20T15:00:00+00:00" };  // a report that changes is new again
    expect(unreadReports([edited, daily, old], s2)).toEqual([edited]);
  });

  it("carries the first version over without hiding the report it skipped", () => {
    const s = fromV1(daily.at, ceo);
    expect(unreadReports(ceo, s)).toEqual([news]);
    expect(seenEntry({}, { ceo: daily.at }, "ceo", ceo)).toEqual(s);
    expect(seenEntry({ ceo: { since: daily.at, opened: {} } }, { ceo: daily.at }, "ceo", ceo)).toEqual({ since: daily.at, opened: {} });
    expect(seenEntry({}, {}, "ceo", ceo)).toBeUndefined();
  });
});
