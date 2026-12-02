import { useEffect, useState } from "react";

/** The one-click buttons under an agent's chat, just above the message box (⚙ Settings → Chat buttons).
 *  Built-ins run a Claude Code command (compact, clear); prompt buttons send their text
 *  to the agent like a typed message. Each can be hidden; prompt buttons can be edited, added, removed. */
export interface ChatButton {
  id: string;
  label: string;
  kind: "compact" | "clear" | "prompt";
  prompt?: string;
  hidden?: boolean;
}

export const STATUS_PROMPT =
  "What is the status of your most recent task? Answer briefly: what is done, what is left, and anything you need from me.";

export const EXPLAIN_PROMPT =
  "Explain that to me again so it is easy to understand, in clear, simple English. Start with the main idea in one or two plain sentences. Then show it: a Mermaid diagram of how the pieces connect or the steps flow, a table when you compare things, and a short list of labelled points with one concrete example. Avoid jargon; when you must use a term, say what it means in a few words.";

const EXPLAIN_BUTTON: ChatButton = { id: "explain", label: "🎨 Explain better", kind: "prompt", prompt: EXPLAIN_PROMPT };

export const DEFAULT_CHAT_BUTTONS: ChatButton[] = [
  { id: "status", label: "📋 Status", kind: "prompt", prompt: STATUS_PROMPT },
  { id: "compact", label: "🗜 Compact", kind: "compact" },
  { id: "clear", label: "🧹 Clear", kind: "clear" },
  EXPLAIN_BUTTON,
];

const KEY = "superapp.chatButtons.v1";
const EVENT = "superapp-chat-buttons";

export function loadChatButtons(): ChatButton[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "");
    if (Array.isArray(v)) {
      // The old Advisor picker (the advisor is always Fable now, set by `hivey migrate`) becomes
      // the Explain button, in the same place.
      const list = v.map((b) => (b && b.kind === "advisor" ? (v.some((x) => x?.id === "explain") ? null : EXPLAIN_BUTTON) : b));
      return list.filter(
        (b): b is ChatButton =>
          b && typeof b.id === "string" && typeof b.label === "string" &&
          ["compact", "clear", "prompt"].includes(b.kind) &&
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
