---
name: groom
description: Rewrite raw Jira tickets into the workhorse template and route each one to its repo. Usage /workhorse:groom <JQL or keys>
---

Get Jira tickets into agent-ready shape, each labelled with the one repo it belongs in.

1. Resolve `$ARGUMENTS` to tickets: a JQL query, or space or comma separated keys (`key in (...)`). Use the Atlassian connector (prefer the claude.ai connector); fetch summary, description, comments, links and labels.
2. Run `workhorse repos` once to get the repos manifest.
3. For each ticket, run the `workhorse:groomer` subagent with the ticket (including its labels) and the full manifest.
4. Replace the ticket's description with the groomer's output and add label `agent-groomed`. Read the `## Repo` line:
   - a manifest name: make that the ticket's only `repo:` label (add `repo:<name>`, remove any other `repo:` label).
   - `Split` or `Unsure`: leave existing `repo:` labels alone and add none. The groomer has put the question under Open questions.
   Never add `agent-ready`: the owner does that after checking, or `/workhorse:go` does it for tickets with no open questions.
5. Report each ticket touched with its link and its repo, and list any open questions the groomer raised.

Write in Australian English with no em dashes.
