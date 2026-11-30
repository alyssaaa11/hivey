import { useEffect, useState, type ReactNode } from "react";

/** Card chrome for diagrams and embeds: a title bar with actions and a full-screen toggle. */
export function Frame({
  kind,
  title,
  actions,
  className,
  children,
}: {
  kind: string;
  title?: string;
  actions?: ReactNode;
  className?: string;
  children: (full: boolean) => ReactNode;
}) {
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);
  return (
    <div className={`frame ${className ?? ""} ${full ? "full" : ""}`}>
      <div className="frame-bar">
        <span className="frame-kind">{kind}</span>
        {title && <span className="frame-title" title={title}>{title}</span>}
        <span className="frame-actions">
          {actions}
          <button className="link" onClick={() => setFull(!full)}>{full ? "close ✕" : "full screen"}</button>
        </span>
      </div>
      <div className="frame-body">{children(full)}</div>
    </div>
  );
}
