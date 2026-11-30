import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isRemote, normalizeLocal } from "./media";

export interface Agent {
  key: string;
  herdr_name: string | null;
  kind: string;
  model: string | null;
  pane_id: string | null;
  role: string;
  status: string;
  queued: number;
}
export interface Swarm {
  slug: string;
  root: string;
  solo?: boolean;
  home?: boolean;
  paused?: boolean;
  agents: Agent[];
  profile?: { description?: string } | null;
}
export interface TranscriptChunk {
  file: string | null;
  offset: number;
  reset: boolean;
  lines: string[];
}
export interface ChatGptReply {
  code: number;
  text: string;
  html: string | null;
  stderr: string;
}

let homeDir = "";
export async function initHome(): Promise<string> {
  homeDir = await invoke<string>("home");
  return homeDir;
}
export const home = () => homeDir;

/** URL the webview can load for a media reference (local files go through the asset protocol). */
export function mediaUrl(src: string): string {
  if (isRemote(src)) return src;
  return convertFileSrc(normalizeLocal(src, homeDir));
}

export const api = {
  claudeSend: (a: {
    chatId: string;
    prompt: string;
    sessionId?: string;
    cwd?: string;
    model?: string;
    permissionMode?: string;
    rich: boolean;
  }) => invoke<void>("claude_send", a),
  claudeStop: (chatId: string) => invoke<void>("claude_stop", { chatId }),
  hiveyAgents: () => invoke<{ swarms: Swarm[] }>("hivey_agents"),
  hiveySend: (swarm: string, agent: string, text: string, urgent = false) =>
    invoke<string>("hivey_send", { swarm, agent, text, urgent }),
  agentTranscript: (root: string, session: string | undefined, file: string | null, offset: number) =>
    invoke<TranscriptChunk>("agent_transcript", { root, session, file, offset }),
  hiveyPanes: () => invoke<import("./agents").Pane[]>("hivey_panes"),
  paneSend: (paneId: string, text: string) => invoke<void>("pane_send", { paneId, text }),
  chatgptSend: (chatId: string, text: string, newChat: boolean, model?: string, effort?: string) =>
    invoke<ChatGptReply>("chatgpt_send", { chatId, text, newChat, model, effort }),
  chatgptReread: (chatId: string) => invoke<ChatGptReply>("chatgpt_reread", { chatId }),
  chatgptRelease: (chatId: string) => invoke<void>("chatgpt_release", { chatId }),
  chatgptStatus: () => invoke<{ code: number; stdout: string; stderr: string }>("chatgpt_status"),
  openExternal: (target: string) => invoke<void>("open_external", { target }),
  publishDesks: (desks: unknown[]) => invoke<void>("publish_desks", { desks }),
  fleetUrl: () => invoke<string>("fleet_url"),
  demoDir: () => invoke<string>("demo_dir"),
  startupView: () => invoke<string | null>("startup_view"),
  uiLog: (line: string) => invoke<void>("ui_log", { line }).catch(() => {}),
};

export function onClaude(
  line: (chatId: string, line: string) => void,
  exit: (chatId: string, code: number, stderr: string) => void,
): Promise<UnlistenFn[]> {
  return Promise.all([
    listen<{ chat_id: string; line: string }>("claude-line", (e) => line(e.payload.chat_id, e.payload.line)),
    listen<{ chat_id: string; code: number; stderr: string }>("claude-exit", (e) =>
      exit(e.payload.chat_id, e.payload.code, e.payload.stderr),
    ),
  ]);
}
