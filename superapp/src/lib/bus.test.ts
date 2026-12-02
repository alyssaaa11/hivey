import { describe, expect, it } from "vitest";
import { fromYou, parseBus } from "./bus";

const FOOT = '\n(Reply only if you must act or were asked a question. Acks and status updates: hivey msg send <agent> --fyi "…")';

describe("parseBus", () => {
  it("reads one message", () => {
    expect(parseBus("[hivey] from human [m1-1]: hello there" + FOOT)).toEqual([{ from: "human", text: "hello there", urgent: false, fyi: false }]);
  });
  it("reads a digest inside pasted_content, with FYIs and a multi-line message", () => {
    const t = '<pasted_content id="671e"> [hivey · 2 messages]\n1. from human [m1796116327234-1]: yes please add it\nsecond line\nFYI (no reply needed):\n- from hivey/hivey [m17-28]: Got the memory proposal.' + FOOT + ' </pasted_content id="671e">';
    const got = parseBus(t)!;
    expect(got).toHaveLength(2);
    expect(got[0]).toEqual({ from: "human", text: "yes please add it\nsecond line", urgent: false, fyi: false });
    expect(got[1]).toMatchObject({ from: "hivey/hivey", text: "Got the memory proposal.", fyi: true });
    expect(fromYou(got[0])).toBe(true);
    expect(fromYou(got[1])).toBe(false);
  });
  it("keeps urgency and ignores replies' (re …)", () => {
    expect(parseBus("[hivey] from ceo (urgent) (re m9) [m2-3]: now" + FOOT)![0]).toMatchObject({ from: "ceo", urgent: true, text: "now" });
  });
  it("leaves normal prompts alone", () => {
    expect(parseBus("what about [hivey] later?")).toBeNull();
    expect(parseBus("plain question")).toBeNull();
  });
  it("keeps a leftover prompt-box draft in front of the header as your words", () => {
    const got = parseBus("yes restart it[Image #1][hivey] from human [m1796202782827-1]: Yes, go ahead." + FOOT)!;
    expect(got.map((m) => m.text)).toEqual(["yes restart it", "Yes, go ahead."]);
    expect(got.every(fromYou)).toBe(true);
  });
  it("still ignores ordinary text that only mentions [hivey]", () => {
    expect(parseBus("what does [hivey] do?")).toBeNull();
  });
});
