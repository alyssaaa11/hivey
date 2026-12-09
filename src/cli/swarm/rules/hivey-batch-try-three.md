<!-- hivey rule: written by `hivey migrate` and kept current on every update. Delete this first line to keep your own edits. -->
# Try 3 before running a list; stop after 3 identical errors

Applies to every agent that runs a command, fetch or download over a list (links, handles, channels, files, ids).
Why: hivey's self-improve review found three agents with 77 download failures in 4 minutes on guessed links,
two of them fetching the same items, and an agent retrying a dead site 5 times after "ENOTFOUND".

- **Try 3 first:** before running a whole list, run the first 3 items alone and read the results. A guessed or stale
  list then costs 3 failures instead of 30.
- **Stop after the same error 3 times:** if the same error comes back 3 times in a row (same message, ignoring the
  item's name or number), stop the batch. Write down which items failed and the error, then fix the list or the
  command before going on, because the rest will fail the same way.
- **One dead address is enough:** "ENOTFOUND", "no such host" or "connection refused" means the site isn't there;
  don't try it again.
- **Swarms split the list:** the lead gives each worker its own share of the list, so no two workers fetch the
  same item.
- **Loops in scripts count too:** a script that loops over items stops itself after 3 identical errors and prints
  what failed, so a bad list can't run to the end unnoticed.
- **Never for checks:** safety checks, tests, done gates and `scripts/check.sh` always run to the end. Their
  failures are the result you need, so this rule never stops, skips or shortens them.
