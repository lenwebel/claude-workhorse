---
name: go
description: Groom Jira tickets, route each to its repo, and immediately run every one that has no open questions. With no arguments, works your To Do tickets in the open sprint, highest priority first. Usage /workhorse:go [JQL or keys]
---

One command from raw tickets to running coordinators. There is no confirmation step.

1. Tickets: `$ARGUMENTS` if given (a JQL query, or space or comma separated keys). If empty, use `goJql` from `workhorse config` (by default: tickets assigned to you in the open sprint, status category To Do, not already `agent-working` or `agent-done`, highest priority first). Say which query you used and list the tickets it returned, in order, with links.
2. Groom those tickets exactly as the `/workhorse:groom` skill describes. Tickets it drops (outside workhorse's projects) go no further. Already groomed tickets are groomed again, so the repo choice and the not-agent-work check always reflect the current summary, comments and rules; regrooming keeps the original description.
3. Hold back every ticket that has any of:
   - an `Open questions` section in its new description with anything other than "None",
   - a `## Repo` line of `None` (not a code change workhorse should make, such as a prod rollout, a deploy, console work or a document),
   - not exactly one `repo:` label after grooming.
   Remove label `agent-ready` from each held-back ticket, so a later `/workhorse:run` cannot start it before its questions are answered. List each one with its link and why (its questions, or why it is not agent work), so the owner can answer on the ticket and rerun.
4. Add label `agent-ready` to the rest.
5. Follow the `/workhorse:run` skill with JQL `key in (<those keys>) ORDER BY priority DESC, created ASC`, so only these tickets are considered and the highest priority ones take the parallel slots first.

If no ticket is left after step 3, say so and stop. Write in Australian English with no em dashes.
