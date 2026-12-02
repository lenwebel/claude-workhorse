---
name: go
description: Groom tickets (Jira and GitHub issues), route each to its repo, and immediately run every one that has no open questions. With no arguments, works your To Do sprint tickets and your open GitHub issues, highest priority first. Usage /workhorse:go [JQL | keys, projects, repos]
---

One command from raw tickets to running coordinators. There is no confirmation step. `READY` below means `readyLabel` from `workhorse config` (default `agent-ready`).

1. Tickets: run `workhorse targets '<$ARGUMENTS>'`, passing the whole argument string as one single-quoted shell argument (write each `'` inside it as `'\''`) so quotes and brackets in a JQL query survive. It prints `{ jql, github: [{ repo, numbers }], onlyRepos }`: with no arguments, `goJql` (by default your To Do tickets in the open sprint, not already `agent-working` or `agent-done`, highest priority first) plus your open issues in every repo with `"tracker": "github"`; a Jira project key or a GitHub-tracked repo narrows that to it; a Jira-routed repo searches the Jira default and sets `onlyRepos`; ticket keys (`ABC-12`, `<repo>-<number>` for a GitHub issue) pick exactly those; a JQL query is used as given. It exits non-zero on a word it does not recognise: report that and stop.
   - `jql` not null: search Jira with it. `jql` null: this run has no Jira tickets. Do not search, groom, label or run anything in Jira, and do not fall back to `goJql` or any other default query.
   - `github` empty: this run has no GitHub issues; do not list any.
   - Each `github` entry: `workhorse issues <repo>` (your open issues, highest priority first), or `workhorse issues <repo> <numbers...>` for the numbers given.
   Say what you searched and list the tickets found, in order, with links. Every later step works on this list only.
2. Scope check, before anything is changed. With `onlyRepos` set, a Jira ticket named by key, or from a project that was named, is in scope and skips this check. Every other Jira ticket is in scope only if it ends up routed to a repo in `onlyRepos`:
   - A ticket whose existing `repo:` label names a repo outside `onlyRepos` is out of scope: leave it untouched. A label inside `onlyRepos` counts only if `workhorse config <KEY> --repo <name>` succeeds (that repo takes this ticket's project); otherwise the ticket is out of scope too.
   - For a ticket with no `repo:` label, run the `workhorse:groomer` subagent first (with the manifest from `workhorse repos --tracker jira --project <its project>` and a `workhorse tree <repo>` snapshot of each repo in it, as `/workhorse:groom` step 4 describes) and keep its output without writing anything. If its `## Repo` line is not in `onlyRepos`, the ticket is out of scope: leave it untouched.
   Report out-of-scope tickets as "not for this repo" and drop them. Nothing outside the scope is ever edited.
3. Groom the in-scope tickets exactly as the `/workhorse:groom` skill describes (reuse a groomer output from step 2 rather than grooming twice). Tickets it drops (outside workhorse's projects) go no further. Already groomed tickets are groomed again, so the repo choice and the not-agent-work check always reflect the current summary, comments and rules; regrooming keeps the original description.
4. Hold back every ticket that has any of:
   - an `Open questions` section in its new description with anything other than "None",
   - a `## Repo` line of `None` (not a code change workhorse should make, such as a prod rollout, a deploy, console work or a document),
   - a `## Validity` line other than `Confirmed` or `Partly done`, or no Validity section (the ticket is already done, contradicted by the code, or could not be checked against it),
   - for a Jira ticket, not exactly one `repo:` label after grooming; for a GitHub issue, a `## Repo` line other than its own repo.
   Remove label `READY` from each held-back ticket, so a later `/workhorse:run` cannot start it before its questions are answered. List each one with its link and why (its questions, or why it is not agent work), so the owner can answer on the ticket and rerun.
5. Add label `READY` to the rest.
6. Follow the `/workhorse:run` skill with exactly these tickets and nothing else: Jira JQL `key in (<those keys>) ORDER BY priority DESC, created ASC` only if there are Jira tickets left, and `workhorse issues <repo> <numbers...>` only for GitHub issues left. Skip run's default queries entirely, so only these tickets are considered and the highest priority ones take the parallel slots first.

Labels on Jira go through the Atlassian connector; on GitHub issues through `workhorse label <KEY> --add ... --remove ...`. If no ticket is left after step 4, say so and stop. Write in Australian English with no em dashes.
