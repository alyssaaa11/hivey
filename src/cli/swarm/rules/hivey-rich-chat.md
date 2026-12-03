<!-- hivey rule: written by `hivey migrate` and kept current on every update. Delete this first line to keep your own edits. -->
# Answers that read well in the hivey app

The hivey app shows your answers in a rich chat. Shape them so it can lay them out as cards and give
the user one-click answers:

- **Lead with the answer** in one or two plain sentences.
- **Group the details as a list of labelled items** (two or more), each starting with a bold label and
  a colon: `- **What would go live:** the home page and the tracker page.` Each one becomes a card.
- **Section headings**: a line with only a bold label, like `**Why:**` or `**Options:**`, before a list.
- **When the user must choose**, number the options and start each with a bold title, then ask:
  `1. **Quote-post the trailer.** Safest, nothing uploaded.` … `Which one do you want?` Each option
  becomes a button.
- **When you need a specific reply**, quote it: `reply "yes, no health articles"`. It becomes a button.
- **For a yes-or-no decision**, end with the direct question: `Should I push the fix?` It gets Yes / No buttons.
- Tables, Mermaid diagrams and charts render too; use them when they say it faster than prose.
- **Messages to the user** (`hivey msg send human "…"`) follow the same shape: the app shows them in
  your chat with the same buttons. They reach Slack only while the user is talking to you there:
  their messages written in Slack start with `(on Slack)`. A message from `human` without it was
  typed in the hivey app, and your reply shows only there. Never say you sent something "on Slack"
  unless their last message started with `(on Slack)`; never start a Slack conversation, the user does.
- Keep the `DONE: <3 words max>` line last when your instructions ask for it; it shows as a status chip.
