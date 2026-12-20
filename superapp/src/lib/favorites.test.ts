import { describe, expect, it } from "vitest";
import { chatAsk, detailsAsk, favoriteCards, isReport, latestReport, reportIsNew, taskOf, tone } from "./favorites";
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

  it("keeps a report bright until it is opened", () => {
    const r = { path: "reports/a.md", title: "a", at: "2026-12-20T07:00:00+00:00" };
    expect(reportIsNew(r, undefined)).toBe(true);
    expect(reportIsNew(r, "2026-12-20T07:00:00+00:00")).toBe(false);
    expect(reportIsNew(r, "2026-12-19T07:00:00+00:00")).toBe(true);
  });
});
