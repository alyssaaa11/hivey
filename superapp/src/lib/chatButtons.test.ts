import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CHAT_BUTTONS, loadChatButtons } from "./chatButtons";

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
} as Storage;

describe("loadChatButtons", () => {
  beforeEach(() => store.clear());

  it("has Explain better in place of the Advisor picker by default", () => {
    expect(DEFAULT_CHAT_BUTTONS.map((b) => b.id)).toEqual(["status", "compact", "clear", "explain", "wiki", "autocompact"]);
  });

  it("turns a saved Advisor picker into Explain better, in the same place", () => {
    store.set("superapp.chatButtons.v1", JSON.stringify([
      { id: "advisor", label: "🧠 Advisor…", kind: "advisor" },
      { id: "status", label: "📋 Status", kind: "prompt", prompt: "s" },
    ]));
    expect(loadChatButtons().map((b) => b.id)).toEqual(["explain", "status", "wiki", "autocompact"]);
  });

  it("drops the Advisor picker when Explain better is already there", () => {
    store.set("superapp.chatButtons.v1", JSON.stringify([
      { id: "explain", label: "Mine", kind: "prompt", prompt: "e" },
      { id: "advisor", label: "🧠 Advisor…", kind: "advisor" },
    ]));
    expect(loadChatButtons().map((b) => b.label)).toEqual(["Mine", "📚 File to wiki", "📏 Auto-compact"]);
  });

  it("adds File to wiki to a saved list once, and leaves it out after it was removed", () => {
    store.set("superapp.chatButtons.v1", JSON.stringify([{ id: "status", label: "📋 Status", kind: "prompt", prompt: "s" }]));
    expect(loadChatButtons().map((b) => b.id)).toEqual(["status", "wiki", "autocompact"]);
    store.set("superapp.chatButtons.v1", JSON.stringify([{ id: "status", label: "📋 Status", kind: "prompt", prompt: "s" }]));
    expect(loadChatButtons().map((b) => b.id)).toEqual(["status"]);
  });
});

describe("explain better switch", () => {
  it("adds its note to typed prompts, never to slash commands or empty text", async () => {
    const { withExplain, EXPLAIN_EVERY, EXPLAIN_PROMPT } = await import("./chatButtons");
    expect(withExplain("why is it slow?")).toBe(`why is it slow?\n\n<hivey-explain>${EXPLAIN_EVERY}</hivey-explain>`);
    expect(withExplain("/compact")).toBe("/compact");
    expect(withExplain("  ")).toBe("  ");
    expect(withExplain("hi", EXPLAIN_PROMPT)).toContain(EXPLAIN_EVERY);
    expect(withExplain("hi", "Use one short paragraph.")).toContain("<hivey-explain>Use one short paragraph.</hivey-explain>");
  });
  it("is hidden from your bubble", async () => {
    const { withExplain } = await import("./chatButtons");
    const { cleanUserText } = await import("./claude");
    expect(cleanUserText(withExplain("why is it slow?"))).toBe("why is it slow?");
  });
});
