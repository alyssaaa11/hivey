import { useEffect, useRef, useState } from "react";
import embed from "vega-embed";

export function Chart({ spec, streaming }: { spec: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (streaming || !ref.current) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(spec);
    } catch (e) {
      setError(`not valid JSON: ${(e as Error).message}`);
      return;
    }
    const s = parsed as Record<string, unknown>;
    const full = { width: "container", background: "transparent", ...s, autosize: { type: "fit", contains: "padding" } };
    let view: { finalize: () => void } | undefined;
    embed(ref.current, full as never, { actions: { export: true, source: false, compiled: false, editor: false }, theme: "dark", renderer: "svg" })
      .then((r) => {
        view = r;
        setError(null);
      })
      .catch((e: unknown) => setError(String(e instanceof Error ? e.message : e)));
    return () => view?.finalize();
  }, [spec, streaming]);

  return (
    <div className="chart-wrap">
      {error && <div className="muted small">chart error: {error}</div>}
      {(streaming || error) && <pre><code>{spec}</code></pre>}
      <div className="chart" ref={ref} style={{ display: streaming || error ? "none" : "block" }} />
    </div>
  );
}
