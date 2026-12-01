/** One-click answers for an agent's last message: what it asked you to reply, the options it listed, or
 *  yes / no for a yes-or-no question. Each has a short label for the button and the text it sends. */
export interface QuickReply {
  label: string;
  send: string;
}

const clean = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export function suggestReplies(text: string): QuickReply[] {
  const out: QuickReply[] = [];
  const add = (label: string, send: string) => {
    const s = send.trim();
    if (s && !out.some((r) => r.send.toLowerCase() === s.toLowerCase())) out.push({ label: short(label.trim()), send: s });
  };
  const body = text.replace(/```[\s\S]*?(```|$)/g, "");

  // 1. Asked for an exact reply: reply "yes, no health articles" / say 'go' / answer with “ship it”.
  const quoted = /\b(?:reply|replies|say|answer|respond|type|write back)(?:\s+(?:with|me|back))*\s*:?\s*(?:"([^"\n]{1,100})"|“([^”\n]{1,100})”|'([^'\n]{1,100})'|`([^`\n]{1,100})`)/gi;
  for (const m of body.matchAll(quoted)) {
    const t = m[1] ?? m[2] ?? m[3] ?? m[4] ?? "";
    add(t, t);
  }

  // 2. Numbered options it asks you to pick from (a numbered list and a question after or before it).
  const lines = body.split("\n");
  const asks = /\?\s*$/.test(clean(lines.filter((l) => l.trim()).slice(-3).join(" "))) || /\b(which|pick|choose|option|prefer)\b/i.test(body);
  const items: { n: string; title: string }[] = [];
  for (const l of lines) {
    const m = /^\s{0,3}(\d{1,2})[.)]\s+(.+)$/.exec(l);
    if (!m) continue;
    const bold = /^\*\*(.+?)\*\*/.exec(m[2].trim());
    const title = clean(bold ? bold[1] : m[2].split(/(?<=[.:;!?])\s/)[0]).replace(/[.:]$/, "");
    items.push({ n: m[1], title });
  }
  if (asks && items.length >= 2 && items.length <= 6 && /\b(options?|which|pick|choose|prefer|want)\b/i.test(body)) {
    for (const it of items) add(`${it.n}. ${it.title}`, `${it.n}. ${it.title}`);
  }

  // 3. A yes-or-no question at the end (only when nothing more specific was found).
  if (!out.length) {
    const tail = clean(lines.filter((l) => l.trim() && !/^\s*(DONE|BLOCKED|WAITING)\b/i.test(l)).slice(-2).join(" "));
    if (/\b(should i|shall i|do you want|want me to|ok to|okay to|can i|may i|go ahead|proceed|is that ok|sound good)\b[^?]*\?\s*$/i.test(tail)) {
      add("✅ Yes", "Yes, go ahead.");
      add("✋ No", "No, don't.");
    }
  }
  return out.slice(0, 6);
}
