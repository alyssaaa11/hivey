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
/** hivey: one fleet agent as the ⭐ Favorites bar gets it (fleet.json, slimmed in lib.rs fleet_favorites). */
export interface FavAgent {
  id: string;
  pane?: string;
  hv_session?: string;
  name: string;
  emoji?: string;
  status?: string;
  hibernated?: boolean;
  asleep?: boolean;
  stopped?: boolean;
  outside?: boolean;
  superapp?: { kind: string; chat: string } | null;
  session?: string;
  cwd?: string;
  cli_id?: string;
  role?: string;
  swarm?: string;
  schedules?: unknown[];
  needs_you?: string | null;
  bubble?: string | null;
  last_activity?: string;
  /** the 📋 Tasks bar: when you last asked it something, the task the agent logged, the model's words */
  you_at?: string;
  task_log?: { title?: string; done?: string; done_at?: string } | null;
  task?: string | null;
  job?: string | null;
  /** hivey: its wiki's newest pages and reports (the fleet's ⓘ Details list) */
  wiki?: {
    recent?: { path: string; title: string; at: string; folder?: string }[];
    /** hivey: its newest reports on their own (newer fleets): they don't drop off when other pages change */
    reports?: { path: string; title: string; at: string; folder?: string }[];
  } | null;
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
  /** The question it waits on in its terminal (hivey-ask-mirror.py), or null. */
  pending?: unknown;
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
  /** Saves pasted image bytes to /tmp/hivey-pastes and returns the file's path. */
  savePastedImage: (bytes: Uint8Array, ext: string) => invoke<string>("save_pasted_image", bytes, { headers: { "x-ext": ext } }),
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
  // session: a named hivey session (`hivey --session <name>`); left out, the default one
  hiveyAgents: (session?: string) => invoke<{ swarms: Swarm[] }>("hivey_agents", { session }),
  hiveySend: (swarm: string, agent: string, text: string, urgent = false, session?: string) =>
    invoke<string>("hivey_send", { swarm, agent, text, urgent, session }),
  agentTranscript: (root: string, session: string | undefined, file: string | null, offset: number) =>
    invoke<TranscriptChunk>("agent_transcript", { root, session, file, offset }),
  hiveyPanes: (session?: string) => invoke<import("./agents").Pane[]>("hivey_panes", { session }),
  paneSend: (paneId: string, text: string, session?: string) => invoke<void>("pane_send", { paneId, text, session }),
  paneKeys: (paneId: string, keys: string[], text: string | undefined, after: string[], session?: string) =>
    invoke<void>("pane_keys", { paneId, keys, text, after, session }),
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
  appInfo: () => invoke<AppInfo>("app_info"),
  checkUpdate: () => invoke<UpdateCheck>("check_update"),
  runUpdate: () => invoke<void>("run_update"),
  restartApp: () => invoke<void>("restart_app"),
  fleetSettings: (patch?: Partial<FleetSettings>) => invoke<FleetSettings & { error?: string }>("fleet_settings", { patch }),
  petList: () => invoke<{ current: string | null; pets: { id: string; name: string; about: string }[] }>("pet_list"),
  petUse: (id: string | null) => invoke<string>("pet_use", { id }),
  detailsWindow: (id: string, onlyIfOpen = false, wiki?: string) => invoke<void>("details_window", { id, onlyIfOpen, wiki }),
  menuWindow: (open: boolean) => invoke<void>("menu_window", { open }),
  /** hivey: opens or closes the ⭐ Favorites bar in its own window. */
  favoritesWindow: (open: boolean, tasks = false) => invoke<void>("favorites_window", { open, tasks }),
  /** Claude Code's plan usage, as its status line last cached it (null: no status line cache yet) */
  claudeUsage: () => invoke<ClaudeUsage | null>("claude_usage"),
  /** hivey: the starred agent names and the fleet's agents (slim), for the Favorites bar. */
  fleetFavorites: () => invoke<{ favorites: string[] | null; agents: FavAgent[] }>("fleet_favorites"),
  raiseMain: () => invoke<void>("raise_main"),
  /** Opens the agent's terminal (as its 🖥️ Terminal on the fleet page does); id is its fleet desk id. */
  agentTerminal: (id: string) => invoke<string>("agent_terminal", { id }),
  /** Moves a chat outside hivey into the current hivey session; the new pane id. */
  adoptOutside: (id: string) => invoke<string>("adopt_outside", { id }),
};

export interface AppInfo {
  app_version: string;
  hivey: string;
  commit: string;
  repo: string;
  installed: boolean;
}
export interface UpdateCheck {
  latest: string;
  latest_commit: string;
  behind: number;
}

/** `hivey update` output, line by line, then its exit code. */
export function onUpdate(line: (l: string) => void, done: (code: number) => void): Promise<UnlistenFn[]> {
  return Promise.all([
    listen<string>("update-line", (e) => line(e.payload)),
    listen<{ code: number }>("update-done", (e) => done(e.payload.code)),
  ]);
}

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

/** The fleet page's ⚙ settings (kept by the fleet server, shared by every browser and the app). */
export interface FleetSettings {
  /** hivey: the starred agents and sessions (⭐ Favorites), by name. */
  favorites?: string[];
  /** Where ⓘ Details opens: "overlay" over the page, "docked" beside it, "chat" beside the agent's chat. */
  details_mode: string;
  every: string;
  track: string;
  space: string;
  room_theme: string;
  /** "auto" (each agent its own Terminal profile), "default" (the terminal's own) or one profile for all. */
  term_mode: string;
  /** Pin one agent's profile ("" goes back to term_mode). Write-only. */
  term_profile: { agent: string; profile: string };
  term_profiles_list: string[];
  /** How 🖥️ Terminal opens for every agent: "attach" (only it, in its own window) or "hivey" (the workspace on it). */
  term_open_mode: string;
  /** Pin one agent's way ("" goes back to term_open_mode). Write-only. */
  term_open: { agent: string; how: string };
  /** Each agent: its pinned profile and way to open ("" none), and what it uses now. */
  term_agents: { name: string; own: string; profile: string; open_own: string; open: string }[];
  /** Backgrounds you added: write-only add/remove, then the list (urls relative to the fleet page). */
  add_background: { name: string; ext: string; data: string };
  remove_background: string;
  custom_backgrounds: { id: string; name: string; url: string }[];
}

/** hivey: a Claude Code plan window: % used and when it resets (unix seconds) */
export interface UsageWindow { used_percentage?: number; resets_at?: number }
export interface ClaudeUsage { rate_limits?: { five_hour?: UsageWindow; seven_day?: UsageWindow } | null; at?: number | null }
