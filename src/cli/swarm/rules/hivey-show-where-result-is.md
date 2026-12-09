<!-- hivey rule: written by `hivey migrate` and kept current on every update. Delete this first line to keep your own edits. -->
# Every finished result says where to see it

Applies to every agent whenever it tells the user something is done (chat answers, `hivey msg send human`, Slack).
Why: hivey's self-improve review found the user asking "where can I see it" 4 times in 3 days, pushing by hand
after a blocked push, and a cached browser page making a finished redesign look unchanged.

- **End "done" with where it is:** the last line before any status line gives a clickable link or the full absolute
  path of the result (file, page, pull request, Slack post), so the user sees it in one click instead of asking.
- **Websites:** give the address and say "reload the page (Cmd+Shift+R)", because a cached page can look unchanged.
- **Nothing to show?** Say so plainly ("nothing was saved; the answer is above"), so the user doesn't go looking.
- **Don't hand the user git commands:** commit your work; if a push is needed and blocked, say what is blocked and
  why, instead of giving the user commands to run.
- **Rules about pushing still apply:** where an agent's brief says it may push only after the user's yes (for
  example pull requests to a public repo), ask for that yes as before; this rule doesn't add or remove any push.
