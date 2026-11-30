import { useState, type ReactNode } from "react";
import { api, mediaUrl } from "../lib/api";
import { Frame } from "./Frame";

/** Covers an embedded page so the mouse wheel scrolls the chat instead of panning the page.
 *  A click unlocks it until the mouse leaves; full screen is always live. */
export function ClickToInteract({ live, children }: { live: boolean; children: ReactNode }) {
  const [on, setOn] = useState(false);
  const active = live || on;
  return (
    <div className="cti" onMouseLeave={() => setOn(false)}>
      {children}
      {!active && (
        <button className="cti-cover" onClick={() => setOn(true)} title="Click to interact">
          <span className="cti-hint">click to interact</span>
        </button>
      )}
    </div>
  );
}

/** A local HTML page (an archify diagram, an explainer, a report) shown live inside the chat.
 *  Sandboxed without same-origin: its scripts run, but it can't reach the app or its storage. */
export function HtmlEmbed({ src }: { src: string }) {
  const name = src.split("/").pop() ?? src;
  return (
    <Frame
      kind="page"
      title={name}
      className="html-frame"
      actions={<button className="link" onClick={() => api.openExternal(src).catch(() => {})}>open in browser</button>}
    >
      {(full) => (
        <ClickToInteract live={full}>
          <iframe src={mediaUrl(src)} title={name} sandbox="allow-scripts allow-popups" style={{ height: full ? "100%" : 560 }} />
        </ClickToInteract>
      )}
    </Frame>
  );
}
