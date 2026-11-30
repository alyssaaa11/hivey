import { memo, type ReactNode, isValidElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { Mermaid } from "./Mermaid";
import { Chart } from "./Chart";
import { ExcalidrawBlock } from "./Excalidraw";
import { Svg } from "./Svg";
import { Media, MediaStrip } from "./Media";
import { findMedia, mediaKind } from "../lib/media";
import { api } from "../lib/api";

function codeOf(children: ReactNode): { lang: string; code: string } | null {
  const child = Array.isArray(children) ? children[0] : children;
  if (!isValidElement(child)) return null;
  const props = child.props as { className?: string; children?: ReactNode };
  const lang = /language-([\w-]+)/.exec(props.className ?? "")?.[1] ?? "";
  const code = String(props.children ?? "").replace(/\n$/, "");
  return { lang, code };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const CALLOUTS: Record<string, string> = { note: "ℹ️", tip: "💡", important: "⭐", warning: "⚠️", caution: "🛑", success: "✅", question: "❓", info: "ℹ️", danger: "🛑" };

/** GitHub/Obsidian alerts: `> [!TIP] Optional title` becomes a colored callout card. */
function remarkCallouts() {
  return (tree: any) => {
    const walk = (node: any) => {
      if (node.type === "blockquote") {
        const p = node.children?.[0];
        const t = p?.type === "paragraph" ? p.children?.[0] : null;
        const m = t?.type === "text" ? /^\[!(\w+)\][+-]?[ \t]*([^\n]*)\n?/.exec(t.value) : null;
        if (m && CALLOUTS[m[1].toLowerCase()]) {
          const kind = m[1].toLowerCase();
          t.value = t.value.slice(m[0].length);
          const title = m[2].trim() || kind[0].toUpperCase() + kind.slice(1);
          node.data = { hProperties: { className: `callout callout-${kind}` } };
          node.children.unshift({
            type: "paragraph",
            data: { hProperties: { className: "callout-title" } },
            children: [{ type: "text", value: `${CALLOUTS[kind]}  ${title}` }],
          });
          if (!t.value && p.children.length === 1) node.children.splice(1, 1);
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

const local = (h: string) => !/^(https?:|mailto:|#)/i.test(h);

/** Markdown with GFM tables, callouts, math, Mermaid, Vega-Lite charts, Excalidraw drawings,
 *  embedded pages and media. Raw HTML in model output is not rendered (react-markdown's default). */
export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  // Media named in prose (not in code blocks or links) gets players under the text.
  const prose = text.replace(/```[\s\S]*?(```|$)/g, "");
  const linked = new Set<string>();
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)) linked.add(m[1]);
  // A paragraph that is only a media path becomes the player itself, in place.
  const alone = new Set<string>();
  for (const line of prose.split("\n")) {
    const t = line.trim().replace(/^`(.*)`$/, "$1");
    const m = findMedia(t);
    if (m.length === 1 && m[0].src === t) alone.add(t);
  }
  const extra = streaming ? [] : findMedia(prose).filter((r) => !linked.has(r.src) && !alone.has(r.src));

  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkCallouts]}
        rehypePlugins={[rehypeKatex]}
        urlTransform={(u) => u}
        components={{
          pre({ children }) {
            const c = codeOf(children);
            if (c?.lang === "mermaid") return <Mermaid code={c.code} streaming={streaming} />;
            if (c?.lang === "svg") return <Svg code={c.code} streaming={streaming} />;
            if (c?.lang === "excalidraw") return <ExcalidrawBlock code={c.code} streaming={streaming} />;
            if (c && ["vega-lite", "vegalite", "vega", "chart"].includes(c.lang)) return <Chart spec={c.code} streaming={streaming} />;
            return (
              <div className="code">
                {c?.lang && <div className="code-lang">{c.lang}</div>}
                <pre>{children}</pre>
                {c && <button className="copy" onClick={() => navigator.clipboard.writeText(c.code)}>copy</button>}
              </div>
            );
          },
          img({ src }) {
            const s = typeof src === "string" ? src : "";
            return <Media r={{ src: s, kind: mediaKind(s) ?? "image" }} />;
          },
          a({ href, children }) {
            const h = href ?? "";
            const k = mediaKind(h);
            const link = (
              <a href={h} onClick={(e) => { e.preventDefault(); api.openExternal(h).catch(() => {}); }}>
                {children}
              </a>
            );
            if (streaming) return link;
            if (k === "video" || k === "audio" || k === "excalidraw" || (k === "html" && local(h)))
              return <>{link}<Media r={{ src: h, kind: k }} /></>;
            return link;
          },
          p({ children }) {
            const kids = Array.isArray(children) ? children : [children];
            const only = kids.length === 1 ? kids[0] : null;
            const raw = typeof only === "string" ? only : isValidElement(only) && only.type === "code" ? String((only.props as { children?: unknown }).children ?? "") : "";
            const t = raw.trim();
            if (!streaming && t && alone.has(t)) {
              const k = mediaKind(t);
              if (k) return <Media r={{ src: t, kind: k }} />;
            }
            return <p>{children}</p>;
          },
          table({ children }) {
            return <div className="table-wrap"><table>{children}</table></div>;
          },
          input({ checked }) {
            return <span className={`task ${checked ? "on" : ""}`}>{checked ? "✓" : ""}</span>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
      <MediaStrip refs={extra} />
    </div>
  );
});
