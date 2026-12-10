// hivey: ⚙ Settings → Look → Your prompts: the colour of the bubbles with what you typed, so they
// stand out from the answers. Green unless changed; "" keeps the theme's own grey look.
export const PROMPT_COLOR_KEY = "superapp.promptColor.v1";
export const DEFAULT_PROMPT_COLOR = "#22c55e";
export const PROMPT_COLORS: [string, string][] = [
  ["Green", "#22c55e"], ["Blue", "#3b82f6"], ["Purple", "#a855f7"], ["Amber", "#f59e0b"], ["Pink", "#ec4899"],
];

export const loadPromptColor = (): string => {
  const v = localStorage.getItem(PROMPT_COLOR_KEY);
  return v === null ? DEFAULT_PROMPT_COLOR : v;
};

/** "#22c55e" → "34 197 94" (for rgba(var(--mine) / a)); null if it isn't a #rrggbb colour. */
export function hexToRgb(hex: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

/** Paint this window's prompts in the saved colour (or the theme's look when it is off). */
export function applyPromptColor(hex = loadPromptColor()) {
  const rgb = hexToRgb(hex), root = document.documentElement;
  root.classList.toggle("mine-color", !!rgb);
  if (rgb) root.style.setProperty("--mine", rgb);
}

export function savePromptColor(hex: string) {
  localStorage.setItem(PROMPT_COLOR_KEY, hex);
  applyPromptColor(hex);  // other windows hear "storage"
}
