import { useEffect, useState } from "react";
import { Excalidraw, convertToExcalidrawElements, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { Scene } from "./Excalidraw";

/* eslint-disable @typescript-eslint/no-explicit-any */

// Text is measured when skeleton elements are expanded, so the hand-drawn font must be loaded
// first; otherwise boxes are sized for a fallback font and labels get clipped.
async function fontsReady() {
  await Promise.all(["20px Excalifont", "20px Virgil"].map((f) => document.fonts.load(f).catch(() => [])));
}

// Skeleton elements (what a model writes: type, x, y, label, start/end ids) lack the
// bookkeeping fields of saved drawings; Excalidraw expands them into full elements.
async function prepare(scene: Scene): Promise<Scene> {
  await fontsReady();
  const full = scene.elements.every((e) => typeof e?.version === "number" && typeof e?.seed === "number");
  return { ...scene, elements: full ? scene.elements : convertToExcalidrawElements(scene.elements as any, { regenerateIds: false }) };
}

/** A still SVG of the drawing for the chat: it scrolls with the page instead of capturing the wheel. */
export async function renderSvg(scene: Scene): Promise<SVGSVGElement> {
  const s = await prepare(scene);
  return exportToSvg({
    elements: s.elements as any,
    files: (s.files ?? null) as any,
    appState: { ...(s.appState ?? {}), exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: true } as any,
    exportPadding: 24,
  });
}

/** The interactive canvas (pan, zoom), used in full screen. */
export default function ExcalidrawCanvas({ scene }: { scene: Scene }) {
  const [ready, setReady] = useState<Scene | null>(null);
  useEffect(() => {
    let off = false;
    prepare(scene).then((s) => !off && setReady(s));
    return () => {
      off = true;
    };
  }, [scene]);
  if (!ready) return null;
  return (
    <Excalidraw
      initialData={{
        elements: ready.elements as any,
        files: ready.files as any,
        // The dark theme inverts the canvas: a white background renders near-black.
        appState: { ...(ready.appState ?? {}), viewBackgroundColor: "#ffffff", theme: "dark", collaborators: new Map() } as any,
        scrollToContent: true,
      }}
      theme="dark"
      viewModeEnabled
      zenModeEnabled
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: true, toggleTheme: false, changeViewBackgroundColor: false, clearCanvas: false } }}
    />
  );
}
