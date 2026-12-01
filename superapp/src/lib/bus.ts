// A prompt the hivey bus delivered (src/swarm/bus.rs digest): "[hivey] from X [id]: text" for one message,
// or "[hivey · N messages]" with "1. from X [id]: text" lines, "FYI (no reply needed):" with "- from …" lines,
// and a "(Reply only if …)" footer. Claude Code may log it wrapped in <pasted_content id="…">…</pasted_content>.
// The chat shows what you typed as your message and other agents' messages as small notes.

export interface BusMessage {
  from: string;
  text: string;
  urgent: boolean;
  fyi: boolean;
}

const PASTED = /<\/?pasted_content(?:\s+id="[^"]*")?\s*>/g;
const LINE = /^(?:(\d+)\.\s+|-\s+)?from (.+?)( \(urgent\))?(?: \(re [^)]+\))? \[[\w.-]+\]: ?(.*)$/;
const FOOTER = /^\(Reply only if you must act or were asked a question\./;

/** The bus messages in a delivered prompt, or null when the text isn't one. */
export function parseBus(raw: string): BusMessage[] | null {
  const text = raw.replace(PASTED, "").trim();
  if (!/^\[hivey(?: · \d+ messages)?\]/.test(text)) return null;
  const lines = text.split("\n");
  // "[hivey] from X [id]: text" keeps its first message on the header line
  lines[0] = lines[0].replace(/^\[hivey\]\s*/, "").replace(/^\[hivey · \d+ messages\]\s*/, "");
  const out: BusMessage[] = [];
  let fyi = false;
  for (const line of lines) {
    if (FOOTER.test(line.trim())) break;
    if (line.trim() === "FYI (no reply needed):") {
      fyi = true;
      continue;
    }
    const m = LINE.exec(line);
    if (m) out.push({ from: m[2], text: m[4], urgent: !!m[3], fyi: fyi && !m[1] });
    else if (out.length) out[out.length - 1].text += `\n${line}`; // a message over several lines
  }
  for (const m of out) m.text = m.text.trim();
  return out.length ? out : null;
}

/** Messages a person typed (Slack, the app, `hivey msg send` by hand) come "from human". */
export const fromYou = (m: BusMessage) => m.from === "human" || m.from.startsWith("human");
