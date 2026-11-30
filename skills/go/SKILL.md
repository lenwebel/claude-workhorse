---
name: go
description: Groom Jira tickets and immediately run every one that has no open questions. Usage /workhorse:go <JQL or keys>
---

One command from raw tickets to running coordinators. There is no confirmation step.

1. Groom the tickets in `$ARGUMENTS` exactly as the `/workhorse:groom` skill describes.
2. Hold back every ticket whose new description has an `Open questions` section with anything other than "None". List each one with its link and its questions, so the owner can answer on the ticket and rerun.
3. Add label `agent-ready` to the rest.
4. Follow the `/workhorse:run` skill with JQL `key in (<those keys>)`, so only these tickets are considered.

If no ticket is left after step 2, say so and stop. Write in Australian English with no em dashes.
