import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEvent, applyLines, cleanUserText, messageToHuman, type Chat } from "./claude";
import { findMedia, normalizeLocal } from "./media";

const empty: Chat = { messages: [] };

describe("stream-json", () => {
  it("builds the reply from a recorded claude -p run", () => {
    const lines = readFileSync(new URL("./fixtures/stream.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean);
    const chat = applyLines(empty, lines);
    expect(chat.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(chat.messages).toHaveLength(1);
    const m = chat.messages[0];
    expect(m.streaming).toBe(false);
    const text = m.blocks.find((b) => b.kind === "text");
    expect(text && text.kind === "text" && text.text).toContain("```mermaid");
    // Full assistant events after partials must not duplicate blocks.
    expect(m.blocks.filter((b) => b.kind === "text")).toHaveLength(1);
  });

  it("attaches tool results to their tool call", () => {
    let c = applyEvent(empty, {
      type: "assistant",
      message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
    });
    c = applyEvent(c, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a.mp4" }] } });
    const b = c.messages[0].blocks[0];
    expect(b.kind === "tool" && b.result).toBe("a.mp4");
  });

  it("merges session-log lines that share a message id", () => {
    const c = applyLines(empty, [
      JSON.stringify({ type: "assistant", message: { id: "m", content: [{ type: "thinking", thinking: "hmm" }] } }),
      JSON.stringify({ type: "assistant", message: { id: "m", content: [{ type: "text", text: "hi" }] } }),
      "not json",
    ]);
    expect(c.messages).toHaveLength(1);
    expect(c.messages[0].blocks.map((b) => b.kind)).toEqual(["thinking", "text"]);
  });

  it("hides injected wrappers in user prompts", () => {
    expect(cleanUserText("<system-reminder>x</system-reminder>")).toBe("");
    expect(cleanUserText("[hivey] hello <system-reminder>x</system-reminder>")).toBe("[hivey] hello");
    expect(cleanUserText("<task-notification>\n<task-id>a1</task-id>\n<result>VERDICT: FAIL</result>\n</task-notification>")).toBe("");
    expect(cleanUserText("<task-notification><status>completed</status>")).toBe("");
  });
});

describe("compaction", () => {
  it("shows Claude Code's summary as a compact note, not as your prompt", () => {
    const ev = { type: "user", isCompactSummary: true, uuid: "u1", message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context.\n\nSummary: ..." } };
    const chat = applyEvent(empty, ev);
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0].compact).toBe(true);
    const plain = applyEvent(empty, { type: "user", uuid: "u2", message: { role: "user", content: [{ type: "text", text: "This session is being continued from a previous conversation. Summary" }] } });
    expect(plain.messages[0].compact).toBe(true);
    expect(applyEvent(empty, { type: "user", uuid: "u3", message: { role: "user", content: "hello" } }).messages[0].compact).toBeUndefined();
  });
});

describe("media", () => {
  it("finds local and remote media", () => {
    const refs = findMedia("Saved to /Users/a/out/clip.mp4.\nAlso ~/x/s.wav and https://e.com/p.png?x=1 and `/tmp/d.pdf`");
    expect(refs.map((r) => [r.src, r.kind])).toEqual([
      ["/Users/a/out/clip.mp4", "video"],
      ["~/x/s.wav", "audio"],
      ["https://e.com/p.png", "image"],
      ["/tmp/d.pdf", "pdf"],
    ]);
  });
  it("embeds local pages and drawings, not web pages", () => {
    const refs = findMedia("Created /Users/a/.archify/x/flow.html and ~/d/board.excalidraw; docs at https://e.com/guide.html");
    expect(refs.map((r) => [r.src, r.kind])).toEqual([
      ["/Users/a/.archify/x/flow.html", "html"],
      ["~/d/board.excalidraw", "excalidraw"],
    ]);
  });
  it("normalizes paths", () => {
    expect(normalizeLocal("~/a.mp4", "/Users/a")).toBe("/Users/a/a.mp4");
    expect(normalizeLocal("file:///tmp/a%20b.mp3", "/h")).toBe("/tmp/a b.mp3");
  });
});

import { agentChats } from "./agents";

describe("agent chats", () => {
  it("lists side chats next to the registered agent and skips scripts", () => {
    const swarms = [{ slug: "ceo", root: "/a/ceo", agents: [{ key: "ceo", herdr_name: null, kind: "claude", model: null, pane_id: "wR:p1", role: "master", status: "idle", queued: 0 }] }];
    const panes = [
      { pane_id: "wR:p1", agent: "claude", agent_session: { value: "s1" }, cwd: "/a/ceo", tokens: { role: "master", swarm: "ceo" } },
      { pane_id: "wR:pF", agent: "claude", agent_session: { value: "s2" }, cwd: "/a/ceo", terminal_title_stripped: "Claude Code", tokens: { job: "tool setup" } },
      { pane_id: "wR:pG", cwd: "/a/ceo", tokens: { role: "script", swarm: "ceo" } },
      { pane_id: "wX:p1", cwd: "/a/shell" },
    ];
    const chats = agentChats(panes, swarms);
    expect(chats.map((c) => [c.title, c.group, c.session, c.swarm ?? null])).toEqual([
      ["ceo", "ceo", "s1", "ceo"],
      ["tool setup", "ceo", "s2", null],
    ]);
  });
});

import { buildDesks } from "./desks";

describe("fleet desks", () => {
  it("publishes claude and chatgpt chats with when you last asked", () => {
    const desks = buildDesks(
      [{ id: "c1", title: "Plan", chat: { messages: [{ id: "a", role: "assistant", blocks: [{ kind: "text", text: "Done." }] }], sessionId: "s1" }, settings: { cwd: "~/x", model: "opus" }, youAt: 1_000, youSaid: "plan it" }],
      [{ id: "g1", title: "Movies", turns: [{ role: "user", text: "movies?", at: 2_000 }], busy: true }],
    );
    expect(desks.map((d) => [d.id, d.kind, d.busy, d.done, d.you_at])).toEqual([
      ["superapp/claude/c1", "claude", false, true, "1970-01-01T00:00:01.000Z"],
      ["superapp/chatgpt/g1", "chatgpt", true, false, "1970-01-01T00:00:02.000Z"],
    ]);
    expect(desks[0].answer).toBe("Done.");
  });
  it("dates older chats by their id", () => {
    const id = `c${(1_790_000_000_000).toString(36)}abcd`;
    const [d] = buildDesks([], [{ id, title: "Old", turns: [{ role: "user", text: "hi" }] }]);
    expect(d.you_at).toBe(new Date(1_790_000_000_000).toISOString());
  });
});

describe("messageToHuman", () => {
  it("reads the text an agent sends the human", () => {
    expect(messageToHuman(`hivey msg send human "Which one?\n1. **A.** x"`)).toBe("Which one?\n1. **A.** x");
    expect(messageToHuman(`cd /x && hivey msg send human --urgent 'Should I push?'`)).toBe("Should I push?");
    expect(messageToHuman(`hivey msg send human "$(cat <<'EOF'\nline one\nline "two"\nEOF\n)"`)).toBe('line one\nline "two"');
    expect(messageToHuman(`hivey msg send human "say \\"hi\\"" --fyi`)).toBe('say "hi"');
  });
  it("ignores messages to agents and other commands", () => {
    expect(messageToHuman(`hivey msg send scout "go"`)).toBeNull();
    expect(messageToHuman(`hivey msg inbox`)).toBeNull();
  });
});

describe("context", () => {
  it("tracks the last reply's context use and the model's window", () => {
    let c: Chat = { messages: [] };
    c = applyEvent(c, { type: "assistant", message: { id: "a1", model: "claude-opus-5-5", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 2, cache_read_input_tokens: 137280, cache_creation_input_tokens: 2550, output_tokens: 418 } } });
    expect(c.context).toEqual({ used: 140250, window: 1_000_000 });
    c = applyEvent(c, { type: "assistant", isSidechain: true, message: { id: "a2", model: "claude-haiku-5-5", content: [], usage: { input_tokens: 9 } } });
    expect(c.context?.used).toBe(140250);
    c = applyEvent(c, { type: "assistant", message: { id: "a3", model: "claude-haiku-5-5", content: [], usage: { input_tokens: 1000 } } });
    expect(c.context).toEqual({ used: 1000, window: 200_000 });
  });
});
