import { useEffect, useSyncExternalStore } from "react";
import { api, mediaUrl } from "../lib/api";
import type { MediaRef } from "../lib/media";

// One full-screen viewer for the whole app: any image or video can open it with its gallery.
type State = { items: MediaRef[]; index: number } | null;
let state: State = null;
const subs = new Set<() => void>();
const set = (s: State) => {
  state = s;
  subs.forEach((f) => f());
};

export function openLightbox(items: MediaRef[], index = 0) {
  const shown = items.filter((r) => r.kind === "image" || r.kind === "video");
  if (!shown.length) return;
  set({ items: shown, index: Math.max(0, shown.indexOf(items[index])) });
}

export function Lightbox() {
  const s = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  );
  useEffect(() => {
    if (!s) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") set(null);
      else if (e.key === "ArrowRight") set({ ...s, index: (s.index + 1) % s.items.length });
      else if (e.key === "ArrowLeft") set({ ...s, index: (s.index - 1 + s.items.length) % s.items.length });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s]);
  if (!s) return null;
  const r = s.items[s.index];
  const name = r.src.split("/").pop() ?? r.src;
  const go = (d: number) => set({ ...s, index: (s.index + d + s.items.length) % s.items.length });
  return (
    <div className="lightbox" onClick={() => set(null)}>
      <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
        <span className="lb-name" title={r.src}>{name}</span>
        {s.items.length > 1 && <span className="muted small">{s.index + 1} / {s.items.length}</span>}
        <button className="link" onClick={() => api.openExternal(r.src).catch(() => {})}>open</button>
        <button className="lb-close" onClick={() => set(null)}>✕</button>
      </div>
      <div className="lb-stage" onClick={(e) => e.stopPropagation()}>
        {r.kind === "video" ? (
          <video key={r.src} src={mediaUrl(r.src)} controls autoPlay />
        ) : (
          <img key={r.src} src={mediaUrl(r.src)} alt={name} />
        )}
      </div>
      {s.items.length > 1 && (
        <>
          <button className="lb-nav prev" onClick={(e) => { e.stopPropagation(); go(-1); }}>‹</button>
          <button className="lb-nav next" onClick={(e) => { e.stopPropagation(); go(1); }}>›</button>
        </>
      )}
    </div>
  );
}
