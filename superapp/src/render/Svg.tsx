import { useMemo } from "react";
import DOMPurify from "dompurify";
import { Frame } from "./Frame";

/** A hand-drawn ```svg visual (the way ChatGPT draws its custom diagrams), sanitized:
 *  no scripts, event handlers, foreign objects or external references. */
export function Svg({ code, streaming }: { code: string; streaming?: boolean }) {
  const clean = useMemo(
    () =>
      streaming
        ? ""
        : DOMPurify.sanitize(code, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["foreignObject", "script", "use"], FORBID_ATTR: ["href", "xlink:href"] }),
    [code, streaming],
  );
  if (streaming || !clean.includes("<svg")) {
    return (
      <div className="diagram-fallback">
        <div className="muted small">{streaming ? "drawing…" : "this SVG could not be shown"}</div>
        {!streaming && <pre><code>{code.slice(0, 3000)}</code></pre>}
      </div>
    );
  }
  const title = /<title>([^<]{1,80})<\/title>/.exec(code)?.[1];
  return (
    <Frame kind="visual" title={title} className="svg-frame" actions={<button className="link" onClick={() => navigator.clipboard.writeText(code)}>copy</button>}>
      {() => <div className="svg-visual" dangerouslySetInnerHTML={{ __html: clean }} />}
    </Frame>
  );
}
