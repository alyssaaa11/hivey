import { useEffect, useState } from "react";

/** The one-click buttons under an agent's chat, just above the message box (⚙ Settings → Chat buttons).
 *  Built-ins run a Claude Code command (compact, clear, autocompact); prompt buttons send their text
 *  to the agent like a typed message. Each can be hidden; prompt buttons can be edited, added, removed. */
export interface ChatButton {
  id: string;
  label: string;
  kind: "compact" | "clear" | "autocompact" | "prompt";
  prompt?: string;
  hidden?: boolean;
}

export const STATUS_PROMPT =
  "What is the status of your most recent task? Answer briefly: what is done, what is left, and anything you need from me.";

export const EXPLAIN_PROMPT =
  "Explain that to me again so it is easy to understand, in clear, simple English. Start with the main idea in one or two plain sentences. Then show it: a Mermaid diagram of how the pieces connect or the steps flow, a table when you compare things, and a short list of labelled points with one concrete example. Avoid jargon; when you must use a term, say what it means in a few words.";

/** 🎨 Explain better is a switch: while it is on, every prompt you type to an agent carries this
 *  note, so the first answer already comes explained. The app hides the note in your bubble. */
export const EXPLAIN_EVERY =
  "Answer so it is easy to understand, in clear, simple English. Start with the main idea in one or two plain sentences. Then show it when it helps: a Mermaid diagram of how the pieces connect or the steps flow, a table when you compare things, and a short list of labelled points with one concrete example. Avoid jargon; when you must use a term, say what it means in a few words.";

const EXPLAIN_KEY = "superapp.explainAlways.v1";
const EXPLAIN_EVENT = "superapp-explain-always";

export function explainAlways(): boolean {
  return localStorage.getItem(EXPLAIN_KEY) === "1";
}

export function setExplainAlways(on: boolean) {
  localStorage.setItem(EXPLAIN_KEY, on ? "1" : "0");
  window.dispatchEvent(new Event(EXPLAIN_EVENT));
}

/** Whether 🎨 Explain better is on, kept in step across open chats and windows. */
export function useExplainAlways(): boolean {
  const [on, setOn] = useState(explainAlways);
  useEffect(() => {
    const f = () => setOn(explainAlways());
    window.addEventListener(EXPLAIN_EVENT, f);
    window.addEventListener("storage", f);
    return () => {
      window.removeEventListener(EXPLAIN_EVENT, f);
      window.removeEventListener("storage", f);
    };
  }, []);
  return on;
}

/** A typed prompt with the explain note added (slash commands and empty text stay as they are).
 *  `note` is the Explain button's own text when you changed it, else EXPLAIN_EVERY. */
export function withExplain(t: string, note?: string): string {
  const text = t.trim();
  if (!text || text.startsWith("/")) return t;
  const n = note?.trim() && note.trim() !== EXPLAIN_PROMPT ? note.trim() : EXPLAIN_EVERY;
  return `${t}\n\n<hivey-explain>${n}</hivey-explain>`;
}

const EXPLAIN_BUTTON: ChatButton = { id: "explain", label: "🎨 Explain better", kind: "prompt", prompt: EXPLAIN_PROMPT };

export const WIKI_PROMPT =
  "File what you found in this conversation into your wiki with the hivey-wiki-ingest skill (/hivey-wiki-ingest): the findings, decisions, sources and open questions, as new or updated wiki pages, then the index and log. Leave out chit-chat and anything already in the wiki. When done, list the pages you created or changed. If you have no wiki yet, say so and ask whether to create one with /hivey-create-wiki.";

const WIKI_BUTTON: ChatButton = { id: "wiki", label: "📚 File to wiki", kind: "prompt", prompt: WIKI_PROMPT };

/** Sets how full its context gets before Claude Code auto-summarizes it (/autocompact 100k to 1M). */
const AUTOCOMPACT_BUTTON: ChatButton = { id: "autocompact", label: "📏 Auto-compact", kind: "autocompact" };

export const DEFAULT_CHAT_BUTTONS: ChatButton[] = [
  { id: "status", label: "📋 Status", kind: "prompt", prompt: STATUS_PROMPT },
  { id: "compact", label: "🗜 Compact", kind: "compact" },
  { id: "clear", label: "🧹 Clear", kind: "clear" },
  EXPLAIN_BUTTON,
  WIKI_BUTTON,
  AUTOCOMPACT_BUTTON,
];

/** Buttons added to the defaults after people saved their own list: each is added to a saved list
 *  once (at the end), and stays gone if they remove it afterwards. */
const LATER_DEFAULTS: ChatButton[] = [WIKI_BUTTON, AUTOCOMPACT_BUTTON];
const ADDED_KEY = "superapp.chatButtons.added";

const KEY = "superapp.chatButtons.v1";
const EVENT = "superapp-chat-buttons";

export function loadChatButtons(): ChatButton[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "");
    if (Array.isArray(v)) {
      // The old Advisor picker (the advisor is always Fable now, set by `hivey migrate`) becomes
      // the Explain button, in the same place.
      const list = v.map((b) => (b && b.kind === "advisor" ? (v.some((x) => x?.id === "explain") ? null : EXPLAIN_BUTTON) : b));
      const added: string[] = JSON.parse(localStorage.getItem(ADDED_KEY) ?? "[]");
      const fresh = LATER_DEFAULTS.filter((d) => !added.includes(d.id));
      if (fresh.length) {
        for (const d of fresh) if (!list.some((b) => b?.id === d.id)) list.push(d);
        localStorage.setItem(KEY, JSON.stringify(list.filter(Boolean)));
        localStorage.setItem(ADDED_KEY, JSON.stringify([...added, ...fresh.map((d) => d.id)]));
      }
      return list.filter(
        (b): b is ChatButton =>
          b && typeof b.id === "string" && typeof b.label === "string" &&
          ["compact", "clear", "autocompact", "prompt"].includes(b.kind) &&
          (b.kind !== "prompt" || typeof b.prompt === "string"),
      );
    }
  } catch {
    /* nothing saved yet, or unreadable: the defaults */
  }
  return DEFAULT_CHAT_BUTTONS;
}

export function saveChatButtons(list: ChatButton[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  window.dispatchEvent(new Event(EVENT)); // open chats pick the change up at once
}

export function resetChatButtons() {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(EVENT));
}

/** The current buttons, kept in step with Settings (this window) and other windows (storage event). */
export function useChatButtons(): ChatButton[] {
  const [list, setList] = useState(loadChatButtons);
  useEffect(() => {
    const on = () => setList(loadChatButtons());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);
  return list;
}
