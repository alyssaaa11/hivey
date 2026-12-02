import { useEffect, useState } from "react";

/** The one-click buttons under an agent's chat, just above the message box (⚙ Settings → Chat buttons).
 *  Built-ins run a Claude Code command (compact, clear, advisor); prompt buttons send their text
 *  to the agent like a typed message. Each can be hidden; prompt buttons can be edited, added, removed. */
export interface ChatButton {
  id: string;
  label: string;
  kind: "compact" | "clear" | "advisor" | "prompt";
  prompt?: string;
  hidden?: boolean;
}

export const STATUS_PROMPT =
  "What is the status of your most recent task? Answer briefly: what is done, what is left, and anything you need from me.";

export const DEFAULT_CHAT_BUTTONS: ChatButton[] = [
  { id: "status", label: "📋 Status", kind: "prompt", prompt: STATUS_PROMPT },
  { id: "compact", label: "🗜 Compact", kind: "compact" },
  { id: "clear", label: "🧹 Clear", kind: "clear" },
  { id: "advisor", label: "🧠 Advisor…", kind: "advisor" },
];

const KEY = "superapp.chatButtons.v1";
const EVENT = "superapp-chat-buttons";

export function loadChatButtons(): ChatButton[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "");
    if (Array.isArray(v)) {
      return v.filter(
        (b): b is ChatButton =>
          b && typeof b.id === "string" && typeof b.label === "string" &&
          ["compact", "clear", "advisor", "prompt"].includes(b.kind) &&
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
