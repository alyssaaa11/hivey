import { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import { Frame } from "./Frame";

let seq = 0;
let ready = false;

// Base theme tuned to the app: dark cards, amber borders, readable 15px labels.
function init() {
  if (ready) return;
  ready = true;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict", // no clicks, scripts or HTML labels from model output
    theme: "base",
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
    themeVariables: {
      darkMode: true,
      background: "#11141b",
      fontSize: "15px",
      primaryColor: "#1f2636",
      primaryTextColor: "#eef0f5",
      primaryBorderColor: "#f5b83d",
      secondaryColor: "#17293f",
      secondaryBorderColor: "#6aa9ff",
      secondaryTextColor: "#eef0f5",
      tertiaryColor: "#1c2a22",
      tertiaryBorderColor: "#43c47a",
      tertiaryTextColor: "#eef0f5",
      lineColor: "#7d869c",
      textColor: "#dfe3ec",
      mainBkg: "#1f2636",
      clusterBkg: "#141924",
      clusterBorder: "#353d52",
      edgeLabelBackground: "#151a24",
      nodeBorder: "#f5b83d",
      titleColor: "#f5b83d",
      noteBkgColor: "#2b2414",
      noteTextColor: "#f3e3bd",
      noteBorderColor: "#f5b83d",
      actorBkg: "#1f2636",
      actorBorder: "#6aa9ff",
      actorTextColor: "#eef0f5",
      signalColor: "#c9cfdc",
      signalTextColor: "#dfe3ec",
      labelBoxBkgColor: "#1f2636",
      activationBkgColor: "#2a3346",
      sequenceNumberColor: "#11141b",
      pie1: "#f5b83d", pie2: "#6aa9ff", pie3: "#43c47a", pie4: "#ff6b6b", pie5: "#b48cff", pie6: "#4fd1c5",
      cScale0: "#3a2f14", cScale1: "#14283f", cScale2: "#163222", cScale3: "#3a1a1d", cScale4: "#2a2140",
      git0: "#f5b83d", git1: "#6aa9ff", git2: "#43c47a", git3: "#ff6b6b",
    },
    flowchart: { curve: "basis", padding: 18, nodeSpacing: 46, rankSpacing: 56, useMaxWidth: false },
    sequence: { useMaxWidth: false, mirrorActors: false },
  });
}

export function Mermaid({ code, streaming }: { code: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sketch, setSketch] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (streaming) return;
    init();
    let cancelled = false;
    const src = sketch ? `%%{init: {"look": "handDrawn"}}%%\n${code}` : code;
    mermaid
      .render(`mmd-${seq++}`, src)
      .then(({ svg }) => {
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
          setError(null);
        }
      })
      .catch((e: unknown) => !cancelled && setError(String(e instanceof Error ? e.message : e)));
    return () => {
      cancelled = true;
    };
  }, [code, streaming, sketch]);

  if (streaming || error) {
    return (
      <div className="diagram-fallback">
        <div className="muted small">{error ? `diagram error: ${error.split("\n")[0]}` : "drawing diagram…"}</div>
        <pre><code>{code}</code></pre>
      </div>
    );
  }
  const type = /^\s*(?:%%.*\n\s*)*(\w+)/.exec(code)?.[1] ?? "diagram";
  return (
    <Frame
      kind="diagram"
      title={type}
      className="mermaid-frame"
      actions={
        <>
          <button className="link" onClick={() => setZoom((z) => Math.max(0.4, z - 0.2))}>−</button>
          <button className="link" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button className="link" onClick={() => setZoom((z) => Math.min(3, z + 0.2))}>+</button>
          <button className="link" onClick={() => setSketch(!sketch)}>{sketch ? "clean" : "sketch"}</button>
          <button className="link" onClick={() => navigator.clipboard.writeText(code)}>copy</button>
        </>
      }
    >
      {() => (
        <div className="diagram">
          <div className="diagram-inner" ref={ref} style={{ zoom }} />
        </div>
      )}
    </Frame>
  );
}
