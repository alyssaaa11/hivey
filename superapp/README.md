# superapp

A desktop window for hivey that shows rich output instead of terminal text: Claude Code chats,
your hivey agents' conversations, and ChatGPT.

- **Claude chats** run the real `claude` CLI (`claude -p --output-format stream-json`) on your
  own login and subscription. Pick the folder, model and permission mode for each chat. "rich"
  tells Claude to answer with tables, Mermaid diagrams, Vega-Lite charts, math and media paths.
- **hivey agents** come from `hivey swarm list --json`. The app reads each agent's newest Claude
  Code session log (`~/.claude/projects/<folder>/*.jsonl`) and renders it live. Messages go out
  through `hivey msg send <swarm>/<agent>` and arrive when the agent is idle.
- **ChatGPT** sends through the chatgpt skill's driver, which waits its turn on the shared app
  lock. The app then reads the answer's HTML over the app's debug port (read-only,
  `scripts/cg-html.mjs`), so tables, code and images are kept. The ChatGPT app has to be running
  with `--remote-debugging-port=9230`; see the chatgpt skill.

What it renders: GitHub-flavored Markdown and tables, ```mermaid diagrams, ```vega-lite /
```chart charts, KaTeX math, images, video (mp4/webm/mov), audio (mp3/wav/m4a) and PDFs, from
local paths or URLs in answers and tool results.

## Build and run

```bash
cd superapp
pnpm install
pnpm test                      # parser and media tests
(cd src-tauri && cargo test)   # transcript reader tests
pnpm tauri dev                 # live-reload window
pnpm tauri build --bundles app # src-tauri/target/release/bundle/macos/superapp.app
```

## Safety

- The UI never gets a shell. Each Rust command builds a fixed argv and checks its inputs.
  Prompts go in on stdin or through a temp file, never as flags.
- Model output is untrusted. Markdown is rendered without raw HTML, ChatGPT HTML goes through
  DOMPurify, and Mermaid runs with `securityLevel: strict`.
- Local media load through Tauri's asset protocol, limited to `$HOME`, `/tmp` and `/Volumes`.
  Hidden folders such as `~/.ssh` aren't matched.
- Claude login tokens are never read or copied. Only the `claude` CLI talks to Anthropic.
