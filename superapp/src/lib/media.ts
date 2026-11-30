// Finds media references (local paths and URLs) in text so the UI can embed players and viewers.

/** html = an interactive page (e.g. an archify diagram); excalidraw = a drawing file. */
export type MediaKind = "video" | "audio" | "image" | "pdf" | "html" | "excalidraw";

export interface MediaRef {
  src: string;
  kind: MediaKind;
}

const EXT: Record<string, MediaKind> = {
  mp4: "video", mov: "video", m4v: "video", webm: "video",
  mp3: "audio", wav: "audio", m4a: "audio", aac: "audio", ogg: "audio", flac: "audio",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image",
  pdf: "pdf", html: "html", excalidraw: "excalidraw",
};

const RE = /(?:https?:\/\/[^\s)"'<>`\]]+?|file:\/\/\/[^\s)"'<>`\]]+?|~\/[^\s)"'<>`\]]+?|\/(?:Users|tmp|private|Volumes|var|Applications|opt)\/[^\s)"'<>`\]]+?)\.(mp4|mov|m4v|webm|mp3|wav|m4a|aac|ogg|flac|png|jpe?g|gif|webp|svg|pdf|html|excalidraw)(?=$|[\s)"'<>`\],;:!?]|\.(?:\s|$))/gi;

export function mediaKind(src: string): MediaKind | undefined {
  const m = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(src);
  return m ? EXT[m[1].toLowerCase()] : undefined;
}

/** Every distinct media reference in `text`, in order. */
export function findMedia(text: string): MediaRef[] {
  const seen = new Set<string>();
  const out: MediaRef[] = [];
  for (const m of text.matchAll(RE)) {
    const src = m[0];
    const kind = EXT[m[1].toLowerCase()];
    // Web pages are links, not embeds: only local .html files (diagrams agents made) are shown inline.
    if (kind === "html" && /^https?:/i.test(src)) continue;
    if (kind && !seen.has(src)) {
      seen.add(src);
      out.push({ src, kind });
    }
  }
  return out;
}

/** Local path → absolute path (`~` and file:// resolved); URLs unchanged. */
export function normalizeLocal(src: string, home: string): string {
  if (src.startsWith("file://")) return decodeURI(src.slice(7));
  if (src === "~" || src.startsWith("~/")) return home + src.slice(1);
  return src;
}

export function isRemote(src: string): boolean {
  return /^(https?:|data:|blob:)/i.test(src);
}
