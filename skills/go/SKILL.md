---
name: go
description: Groom tickets (Jira and GitHub issues), route each to its repo, and immediately run every one that has no open questions. With no arguments, works your To Do sprint tickets and your open GitHub issues, highest priority first. Usage /workhorse:go [JQL | keys, projects, repos]
---

One command from raw tickets to running coordinators. There is no confirmation step.

1. Tickets: run `workhorse targets $ARGUMENTS`. It prints `{ jql, github: [{ repo, numbers }], onlyRepos }`: with no arguments, `goJql` (by default your To Do tickets in the open sprint, not already `agent-working` or `agent-done`, highest priority first) plus your open issues in every repo with `"tracker": "github"`; a Jira project key or repo name narrows that to it; ticket keys (`ABC-12`, `<repo>-<number>` for a GitHub issue) pick exactly those; a JQL query is used as given. It exits non-zero on a word it does not recognise: report that and stop.
   - `jql` not null: search Jira with it. `jql` null: this run has no Jira tickets. Do not search, groom, label or run anything in Jira, and do not fall back to `goJql` or any other default query.
   - `github` empty: this run has no GitHub issues; do not list any.
   - Each `github` entry: `workhorse issues <repo>` (your open issues, highest priority first), or `workhorse issues <repo> <numbers...>` for the numbers given.
   Say what you searched and list the tickets found, in order, with links.
2. Groom those tickets exactly as the `/workhorse:groom` skill describes. Tickets it drops (outside workhorse's projects) go no further. Already groomed tickets are groomed again, so the repo choice and the not-agent-work check always reflect the current summary, comments and rules; regrooming keeps the original description.
3. Hold back every ticket that has any of:
   - an `Open questions` section in its new description with anything other than "None",
   - a `## Repo` line of `None` (not a code change workhorse should make, such as a prod rollout, a deploy, console work or a document),
   - for a Jira ticket, not exactly one `repo:` label after grooming; for a GitHub issue, a `## Repo` line other than its own repo.
   - `onlyRepos` set, and a Jira ticket that grooming routed to a repo not in it (unless the ticket was named by key or its project was named). Do not remove `agent-ready` from these; just report them as outside this run.
   Remove label `agent-ready` from each held-back ticket, so a later `/workhorse:run` cannot start it before its questions are answered. List each one with its link and why (its questions, or why it is not agent work), so the owner can answer on the ticket and rerun.
4. Add label `agent-ready` to the rest.
5. Follow the `/workhorse:run` skill with exactly these tickets and nothing else: Jira JQL `key in (<those keys>) ORDER BY priority DESC, created ASC` only if there are Jira tickets left, and `workhorse issues <repo> <numbers...>` only for GitHub issues left. Skip run's default queries entirely, so only these tickets are considered and the highest priority ones take the parallel slots first.

Labels on Jira go through the Atlassian connector; on GitHub issues through `workhorse label <KEY> --add ... --remove ...`. If no ticket is left after step 3, say so and stop. Write in Australian English with no em dashes.
