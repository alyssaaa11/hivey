import { describe, expect, it } from "vitest";
import { chatAsk, favoriteCards, tone } from "./favorites";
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
