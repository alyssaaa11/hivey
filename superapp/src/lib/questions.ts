// A question an agent asks in its terminal (Claude Code's AskUserQuestion), shown in its chat by
// the hivey-ask-mirror.py hook, and the key presses that answer it in the terminal dialog.
// Tested live against Claude Code 2.1.335's dialog:
// - each question opens with the cursor on its first option; "Type something" comes after them;
// - single select: Enter picks the option under the cursor and goes to the next question;
// - multi select: Enter toggles an option; a "Submit" row after "Type something" goes on;
// - a review screen ("Submit answers" first) follows, except for one single-select question.

import type { Msg } from "./claude";

export interface QOption {
  label: string;
  description?: string;
}
export interface Question {
  question: string;
  header?: string;
  options: QOption[];
  multiSelect?: boolean;
}
export interface PendingQuestion {
  tool_use_id?: string;
  questions: Question[];
}

/** One question's answer: a picked option, several (multi select), or typed text (single select). */
export type Answer = { pick: number } | { picks: number[] } | { text: string };

/** What to send, in order: keys, then the typed text, then `after` keys. */
export interface KeyStep {
  keys: string[];
  text?: string;
  after: string[];
}

const downs = (n: number) => Array<string>(Math.max(0, n)).fill("down");

/** Parses the hook's record; null when it isn't a question we can show. */
export function parsePending(v: unknown): PendingQuestion | null {
  const r = v as { tool_use_id?: unknown; questions?: unknown } | null;
  if (!r || !Array.isArray(r.questions) || !r.questions.length) return null;
  const questions: Question[] = [];
  for (const q of r.questions as Record<string, unknown>[]) {
    if (!q || typeof q.question !== "string" || !Array.isArray(q.options)) return null;
    const options = (q.options as Record<string, unknown>[])
      .filter((o) => o && typeof o.label === "string")
      .map((o) => ({ label: o.label as string, description: typeof o.description === "string" ? o.description : undefined }));
    if (!options.length) return null;
    questions.push({ question: q.question, header: typeof q.header === "string" ? q.header : undefined, options, multiSelect: q.multiSelect === true });
  }
  return { tool_use_id: typeof r.tool_use_id === "string" ? r.tool_use_id : undefined, questions };
}

/** True once the session log has the result of that question (answered, or cancelled with Esc). */
export function isAnswered(p: PendingQuestion, messages: Msg[]): boolean {
  if (!p.tool_use_id) return false;
  for (let i = messages.length - 1; i >= 0; i--)
    for (const b of messages[i].blocks) if (b.kind === "tool" && b.id === p.tool_use_id) return b.result !== undefined;
  return false;
}

/** The key presses that give these answers (one per question, in order) in the terminal dialog. */
export function answerKeys(questions: Question[], answers: Answer[]): KeyStep[] {
  if (answers.length !== questions.length) throw new Error("one answer per question");
  const steps: KeyStep[] = [];
  questions.forEach((q, i) => {
    const a = answers[i];
    const n = q.options.length;
    if ("text" in a) {
      if (q.multiSelect) throw new Error("typed answers are for single-select questions");
      steps.push({ keys: downs(n), text: a.text, after: ["enter"] });
    } else if ("pick" in a) {
      if (q.multiSelect || a.pick < 0 || a.pick >= n) throw new Error("bad pick");
      steps.push({ keys: [...downs(a.pick), "enter"], after: [] });
    } else {
      if (!q.multiSelect) throw new Error("several picks are for multi-select questions");
      const picks = [...new Set(a.picks)].sort((x, y) => x - y);
      if (picks.some((p) => p < 0 || p >= n)) throw new Error("bad pick");
      const keys: string[] = [];
      let at = 0;
      for (const p of picks) {
        keys.push(...downs(p - at), "enter");
        at = p;
      }
      keys.push(...downs(n + 1 - at), "enter"); // the Submit row, after "Type something"
      steps.push({ keys, after: [] });
    }
  });
  if (questions.length > 1 || questions[0]?.multiSelect) steps.push({ keys: ["enter"], after: [] }); // review: Submit answers
  return steps;
}
