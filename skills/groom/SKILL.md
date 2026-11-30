---
name: groom
description: Rewrite raw Jira tickets into the workhorse template so agents can work them. Usage /workhorse:groom <JQL or keys>
---

Get Jira tickets into agent-ready shape.

1. Resolve `$ARGUMENTS` to tickets: a JQL query, or space or comma separated keys (`key in (...)`). Use the Atlassian connector (prefer the claude.ai connector); fetch summary, description, comments and links.
2. For each ticket, run the `workhorse:groomer` subagent with the ticket and the repo it maps to (`workhorse config <KEY>` prints it; for an unmapped project it fails, so groom without a repo).
3. Replace the ticket's description with the groomer's output and add label `agent-groomed`. Never add `agent-ready`: the owner does that after checking, or `/workhorse:go` does it for tickets with no open questions.
4. Report each ticket touched with its link, and list any open questions the groomer raised.

Write in Australian English with no em dashes.
