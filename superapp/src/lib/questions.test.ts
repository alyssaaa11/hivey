import { describe, expect, it } from "vitest";
import { answerKeys, isAnswered, parsePending, type Question } from "./questions";
import type { Msg } from "./claude";

const color: Question = { question: "Pick a color", options: [{ label: "Red" }, { label: "Green" }, { label: "Blue" }] };
const fruit: Question = { question: "Pick a fruit", options: [{ label: "Apple" }, { label: "Pear" }] };
const toppings: Question = { question: "Pick toppings", multiSelect: true, options: [{ label: "Salt" }, { label: "Sugar" }, { label: "Honey" }] };

describe("answerKeys", () => {
  it("picks an option of one single-select question, with no review screen", () => {
    expect(answerKeys([color], [{ pick: 1 }])).toEqual([{ keys: ["down", "enter"], after: [] }]);
    expect(answerKeys([color], [{ pick: 0 }])).toEqual([{ keys: ["enter"], after: [] }]);
  });
  it("types a free answer on the Type something row", () => {
    expect(answerKeys([fruit], [{ text: "Lisbon" }])).toEqual([{ keys: ["down", "down"], text: "Lisbon", after: ["enter"] }]);
  });
  it("toggles multi-select options, presses Submit and confirms the review", () => {
    expect(answerKeys([fruit, toppings], [{ pick: 1 }, { picks: [2, 0] }])).toEqual([
      { keys: ["down", "enter"], after: [] },
      { keys: ["enter", "down", "down", "enter", "down", "down", "enter"], after: [] },
      { keys: ["enter"], after: [] },
    ]);
  });
  it("confirms the review of a lone multi-select question", () => {
    expect(answerKeys([{ ...toppings, options: toppings.options.slice(0, 2) }], [{ picks: [1] }])).toEqual([
      { keys: ["down", "enter", "down", "down", "enter"], after: [] },
      { keys: ["enter"], after: [] },
    ]);
  });
  it("refuses answers that don't fit the question", () => {
    expect(() => answerKeys([color], [{ pick: 3 }])).toThrow();
    expect(() => answerKeys([toppings], [{ text: "x" }])).toThrow();
    expect(() => answerKeys([color], [])).toThrow();
  });
});

describe("parsePending", () => {
  it("reads the hook's record and rejects junk", () => {
    const p = parsePending({ tool_use_id: "t1", questions: [{ question: "Q?", header: "H", options: [{ label: "A", description: "a" }], multiSelect: false }] });
    expect(p?.questions[0].options[0]).toEqual({ label: "A", description: "a" });
    expect(parsePending({ questions: [] })).toBeNull();
    expect(parsePending(null)).toBeNull();
    expect(parsePending({ questions: [{ question: "Q?", options: [] }] })).toBeNull();
  });
});

describe("isAnswered", () => {
  const msgs = (result?: string): Msg[] => [{ id: "a", role: "assistant", blocks: [{ kind: "tool", id: "t1", name: "AskUserQuestion", input: {}, result }] }];
  it("is answered once the log has the tool's result", () => {
    const p = { tool_use_id: "t1", questions: [color] };
    expect(isAnswered(p, [])).toBe(false);
    expect(isAnswered(p, msgs())).toBe(false);
    expect(isAnswered(p, msgs("User has answered"))).toBe(true);
  });
});
