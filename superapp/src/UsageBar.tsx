// hivey: Claude Code's plan usage at the top of the menu (5-hour and 7-day windows), from the numbers the
// Claude Code status line caches after each response. ⚙ Settings → Claude Code usage turns it off.
import { useEffect, useState } from "react";
import { api, type ClaudeUsage } from "./lib/api";
import { loadUsageBar, USAGE_BAR_KEY, usageRow } from "./lib/usage";

export function UsageBar() {
  const [on, setOn] = useState(loadUsageBar);
  const [u, setU] = useState<ClaudeUsage | null>(null);
  useEffect(() => {  // the setting can change in the other window (the menu pops out into its own)
    const f = (e: StorageEvent) => { if (e.key === USAGE_BAR_KEY) setOn(loadUsageBar()); };
    const g = () => setOn(loadUsageBar());
    window.addEventListener("storage", f);
    window.addEventListener("hivey-usage-bar", g);
    return () => { window.removeEventListener("storage", f); window.removeEventListener("hivey-usage-bar", g); };
  }, []);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const read = () => api.claudeUsage().then((v) => live && setU(v)).catch(() => {});
    read();
    const t = setInterval(read, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [on]);
  if (!on || !u?.rate_limits) return null;
  const now = new Date();
  const rows = [usageRow("5h", u.rate_limits.five_hour, now), usageRow("7d", u.rate_limits.seven_day, now)].filter((r) => r !== null);
  if (!rows.length) return null;
  const asOf = u.at ? new Date(u.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <div className="usage-bar" title={`Claude Code plan usage${asOf ? `, as of its last response at ${asOf}` : ""}`}>
      {rows.map((r) => (
        <div key={r.label} className={`usage-row ${r.level}`}>
          <span className="usage-lb">{r.label === "5h" ? "5 h" : "Week"}</span>
          <span className="usage-track"><i style={{ width: `${r.left}%` }} /></span>
          <span className="usage-tx">{r.left}% left{r.resets && <em> · {r.resets === "reset" ? "reset" : `resets ${r.resets}`}</em>}</span>
        </div>
      ))}
    </div>
  );
}
