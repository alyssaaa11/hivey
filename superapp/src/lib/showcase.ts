// A built-in sample conversation that shows every kind of rich output the app renders.
// Media paths point at the sample files bundled with the app (see bundle.resources).
import type { Msg } from "./claude";

const F = "```";

export function showcase(dir: string): Msg[] {
  const d = (f: string) => `${dir}/${f}`;
  const reply1 = `**superapp turns Claude's answers into rich pages: structure, visuals and media, all inline.**

# A tour of rich output

## Text that scans

Answers open with a **bold takeaway**, then use section headings, short paragraphs and *emphasis*.
Inline code like \`hivey swarm list\` stands out, and [links](https://github.com) open in your browser.

### Callouts

> [!TIP] Run it on demand
> Rebuild the site any time with \`scripts/build_site.py --public\`.

> [!NOTE]
> Agent transcripts are read live from Claude Code's session logs.

> [!IMPORTANT]
> Messages to agents go through the hivey bus and arrive when the agent is idle.

> [!WARNING]
> "default" permissions can't approve tools in the app yet: pick *accept edits*.

> [!CAUTION]
> Never paste secrets into a chat.

### Lists and tasks

1. **Snapshot** the option chains after the US close
2. **Build** the static site
3. **Deploy** it

- [x] Rich Markdown
- [x] Diagrams, charts and drawings
- [ ] Permission prompts inside the app

## Tables

| Agent | Runs on | Schedule | Status |
|---|---|---|---|
| trading-strategies | Claude Code · opus | 22:20 Mon–Fri | ✅ idle |
| researcher | Codex | on demand | ⏳ working |
| social | Grok | every 6h | ✅ idle |

## Math

The implied move over $t$ years is $\\sigma \\sqrt{t}$, and Black–Scholes prices a call as

$$C = S\\,N(d_1) - K e^{-rt} N(d_2), \\qquad d_{1,2} = \\frac{\\ln(S/K) + (r \\pm \\sigma^2/2)\\,t}{\\sigma\\sqrt{t}}$$

## Code

${F}rust
fn read_new(dir: &Path, offset: u64) -> io::Result<Chunk> {
    let file = newest_jsonl(dir)?;
    let lines = complete_lines(&file, offset)?; // only whole lines
    Ok(Chunk { file, offset: offset + bytes(&lines), lines })
}
${F}
`;

  const reply2 = `## Diagrams

### Mermaid flowchart
Use **sketch** in the frame bar for a hand-drawn look, and **full screen** to zoom in.

${F}mermaid
flowchart LR
  you([You]) --> app[superapp]
  app --> claude[Claude Code]
  app --> gpt[ChatGPT app]
  app --> bus{{hivey bus}}
  bus --> a1[trading-strategies]
  bus --> a2[researcher]
  claude -. stream-json .-> app
${F}

### Sequence

${F}mermaid
sequenceDiagram
  participant U as You
  participant S as superapp
  participant C as claude -p
  U->>S: prompt
  S->>C: stdin + --resume
  C-->>S: stream-json events
  S-->>U: rich answer, live
${F}

### Excalidraw sketch (written inline)

${F}excalidraw
[{"type":"rectangle","id":"a","x":0,"y":0,"width":180,"height":70,"backgroundColor":"#ffec99","fillStyle":"solid","label":{"text":"Snapshot"}},
 {"type":"rectangle","id":"b","x":300,"y":0,"width":180,"height":70,"backgroundColor":"#a5d8ff","fillStyle":"solid","label":{"text":"Build site"}},
 {"type":"ellipse","id":"c","x":600,"y":-5,"width":170,"height":80,"backgroundColor":"#b2f2bb","fillStyle":"solid","label":{"text":"Publish"}},
 {"type":"arrow","x":180,"y":35,"start":{"id":"a"},"end":{"id":"b"},"label":{"text":"nightly"}},
 {"type":"arrow","x":480,"y":35,"start":{"id":"b"},"end":{"id":"c"}}]
${F}

### Excalidraw file

${d("board.excalidraw")}

### archify diagram (a live, interactive page)

${d("architecture.html")}

### Custom SVG visual (drawn by the model, like ChatGPT's)

${F}svg
<svg viewBox="0 0 900 820" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="-apple-system, Inter, sans-serif" text-anchor="middle">
  <title>Knowledge intersection</title>
  <circle cx="450" cy="300" r="235" fill="#6aa9ff" fill-opacity="0.13" stroke="#6aa9ff" stroke-width="3"/>
  <circle cx="300" cy="530" r="235" fill="#43c47a" fill-opacity="0.12" stroke="#43c47a" stroke-width="3"/>
  <circle cx="600" cy="530" r="235" fill="#b48cff" fill-opacity="0.12" stroke="#b48cff" stroke-width="3"/>
  <text x="450" y="200" font-size="60" font-weight="800" fill="#f3f5f9">Claude</text>
  <text x="450" y="242" font-size="25" fill="#c9cfdc">Reasoning and code</text>
  <text x="225" y="580" font-size="56" font-weight="800" fill="#f3f5f9">ChatGPT</text>
  <text x="225" y="620" font-size="25" fill="#c9cfdc">Second opinions</text>
  <text x="680" y="580" font-size="56" font-weight="800" fill="#f3f5f9">Agents</text>
  <text x="680" y="620" font-size="25" fill="#c9cfdc">Long-running work</text>
  <text x="320" y="390" font-size="23" fill="#e6e8ee">Cross-checked</text>
  <text x="320" y="418" font-size="23" fill="#e6e8ee">answers</text>
  <text x="585" y="390" font-size="23" fill="#e6e8ee">Delegated</text>
  <text x="585" y="418" font-size="23" fill="#e6e8ee">tasks</text>
  <text x="450" y="618" font-size="23" fill="#e6e8ee">Shared</text>
  <text x="450" y="646" font-size="23" fill="#e6e8ee">research</text>
  <text x="450" y="448" font-size="24" font-weight="800" fill="#ffd27a">ONE</text>
  <text x="450" y="478" font-size="24" font-weight="800" fill="#ffd27a">WINDOW</text>
</svg>
${F}

## Charts

${F}vega-lite
{"$schema":"https://vega.github.io/schema/vega-lite/v5.json","title":"Agent runs per day",
 "data":{"values":[{"day":"Mon","agent":"trading","runs":6},{"day":"Mon","agent":"research","runs":3},
 {"day":"Tue","agent":"trading","runs":8},{"day":"Tue","agent":"research","runs":4},
 {"day":"Wed","agent":"trading","runs":5},{"day":"Wed","agent":"research","runs":7},
 {"day":"Thu","agent":"trading","runs":9},{"day":"Thu","agent":"research","runs":5},
 {"day":"Fri","agent":"trading","runs":7},{"day":"Fri","agent":"research","runs":6}]},
 "mark":{"type":"bar","cornerRadiusEnd":4},
 "encoding":{"x":{"field":"day","sort":null,"title":null},"y":{"field":"runs","type":"quantitative"},
 "color":{"field":"agent","scale":{"range":["#f5b83d","#6aa9ff"]}},"xOffset":{"field":"agent"}}}
${F}

${F}mermaid
pie title Where the time goes
  "Research" : 42
  "Building" : 33
  "Reviews" : 15
  "Waiting" : 10
${F}

## Media

A video plays inline; **full screen** opens it large.

${d("hivey-h1.mp4")}

Images fill the column. Click one to open it full screen, then use ← → to browse.

${d("hivey-demo.gif")}

Sounds get a player card:

${d("done.mp3")}

> [!TIP]
> The tool steps above are folded: open "steps" to see each command, and click a thumbnail to view it.
`;

  return [
    { id: "s-u1", role: "user", blocks: [{ kind: "text", text: "Show me everything superapp can render." }] },
    {
      id: "s-a1",
      role: "assistant",
      blocks: [
        { kind: "thinking", text: "I'll cover text structure, callouts, tables, math and code first, then diagrams, charts and media." },
        { kind: "text", text: reply1 },
      ],
    },
    { id: "s-u2", role: "user", blocks: [{ kind: "text", text: "Now the visuals: diagrams, charts, video and sound." }] },
    {
      id: "s-a2",
      role: "assistant",
      blocks: [
        { kind: "tool", id: "s-t1", name: "Bash", input: { command: `ls ${dir}`, description: "List the sample files" }, result: ["architecture.html", "board.excalidraw", "done.mp3", "hivey-demo.gif", "hivey-h1.mp4", "poster.jpg"].join("\n") },
        { kind: "tool", id: "s-t2", name: "Read", input: { file_path: d("poster.jpg") }, result: "[image]" },
        { kind: "tool", id: "s-t3", name: "Bash", input: { command: `ffprobe -v error -show_entries format=duration ${d("hivey-h1.mp4")}`, description: "Check the video length" }, result: "duration=19.0" },
        { kind: "text", text: reply2 },
      ],
    },
  ];
}
