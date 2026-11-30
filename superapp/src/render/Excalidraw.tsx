import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl } from "../lib/api";
import { Frame } from "./Frame";

// Excalidraw is large: load it only when a drawing appears.
const Canvas = lazy(() => import("./ExcalidrawCanvas"));

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Scene {
  elements: any[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
}

/** Accepts a .excalidraw file, `{elements}`, or a bare element array (full or skeleton elements). */
export function parseScene(text: string): Scene {
  const d = JSON.parse(text);
  if (Array.isArray(d)) return { elements: d };
  if (d && Array.isArray(d.elements)) return { elements: d.elements, appState: d.appState, files: d.files };
  throw new Error("expected Excalidraw JSON: an elements array or {\"elements\": [...]}");
}

/** The drawing as a still SVG (scrolls with the chat; no wheel capture). */
function StillDrawing({ scene }: { scene: Scene }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    import("./ExcalidrawCanvas")
      .then((m) => m.renderSvg(scene))
      .then((svg) => {
        if (off || !ref.current) return;
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        ref.current.replaceChildren(svg);
        const faces = [...document.fonts].filter((f) => /Excalifont|Virgil/.test(f.family)).map((f) => `${f.family}:${f.status}`);
        api.uiLog(`drawing fonts: ${[...new Set(faces)].join(", ") || "none registered"}`);
      })
      .catch((e) => !off && setError(String(e instanceof Error ? e.message : e)));
    return () => {
      off = true;
    };
  }, [scene]);
  if (error) return <div className="muted small pad">drawing error: {error}</div>;
  return <div className="excalidraw-still" ref={ref}><div className="muted small pad">drawing…</div></div>;
}

function Drawing({ scene, title, source }: { scene: Scene; title?: string; source?: string }) {
  return (
    <Frame
      kind="drawing"
      title={title}
      className="excalidraw-frame"
      actions={source ? <button className="link" onClick={() => navigator.clipboard.writeText(source)}>copy</button> : undefined}
    >
      {(full) =>
        full ? (
          // Full screen: the interactive canvas, for panning and zooming.
          <div className="excalidraw-host" style={{ height: "100%" }}>
            <Suspense fallback={<div className="muted small pad">loading drawing…</div>}>
              <Canvas scene={scene} />
            </Suspense>
          </div>
        ) : (
          <StillDrawing scene={scene} />
        )
      }
    </Frame>
  );
}

/** A ```excalidraw fenced block. */
export function ExcalidrawBlock({ code, streaming }: { code: string; streaming?: boolean }) {
  const parsed = useMemo(() => {
    if (streaming) return null;
    try {
      return { scene: parseScene(code) };
    } catch (e) {
      return { error: String(e instanceof Error ? e.message : e) };
    }
  }, [code, streaming]);
  if (!parsed || "error" in parsed) {
    return (
      <div className="diagram-fallback">
        <div className="muted small">{parsed ? `drawing error: ${parsed.error}` : "drawing…"}</div>
        <pre><code>{code.slice(0, 4000)}</code></pre>
      </div>
    );
  }
  return <Drawing scene={parsed.scene} source={code} />;
}

/** A .excalidraw file on disk. */
export function ExcalidrawFile({ src }: { src: string }) {
  const [state, setState] = useState<{ scene?: Scene; error?: string }>({});
  useEffect(() => {
    let off = false;
    fetch(mediaUrl(src))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => !off && setState({ scene: parseScene(t) }))
      .catch((e) => !off && setState({ error: String(e instanceof Error ? e.message : e) }));
    return () => {
      off = true;
    };
  }, [src]);
  const name = src.split("/").pop() ?? src;
  if (state.error) return <div className="media-missing">can't load <b>{name}</b>: {state.error}</div>;
  if (!state.scene) return <div className="muted small">loading {name}…</div>;
  return <Drawing scene={state.scene} title={name} />;
}
