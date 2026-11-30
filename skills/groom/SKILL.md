---
name: groom
description: Rewrite raw tickets (Jira or GitHub issues) into the workhorse template and route each one to its repo. Usage /workhorse:groom <JQL | keys, projects, repos>
---

Get tickets into agent-ready shape, each tied to the one repo it belongs in. `READY` below means `readyLabel` from `workhorse config` (default `agent-ready`).

1. `$ARGUMENTS` is required. If it is empty, do not groom anything: say that grooming needs tickets, a project, a repo or a JQL query, and stop. Grooming rewrites tickets, so it never falls back to a default set.
2. Resolve it with `workhorse targets '<$ARGUMENTS>'` (one single-quoted argument; see the `/workhorse:go` skill, step 1, including what a null `jql` or empty `github` means) and fetch each ticket's summary, description, comments, links and labels: Jira through the Atlassian connector (prefer the claude.ai connector), GitHub issues with `gh issue view <number> --json title,body,comments,labels,url` run in the repo's `path` from `workhorse repos`. If `onlyRepos` is set, apply the `/workhorse:go` scope check (its step 2) before changing anything.
3. Run `workhorse config` once: drop every Jira ticket whose project key is not under `projects`, and report it as outside workhorse's projects. Never edit those tickets. For each Jira ticket, its manifest is `workhorse repos --tracker jira --project <its project key>`: only the repos allowed to take that project's tickets. Jira tickets are never routed to a repo whose tracker is `github`, or to a repo of another client's project.
4. For each remaining ticket, run the `workhorse:groomer` subagent with the ticket (including its labels) and the manifest: the Jira manifest for a Jira ticket, or just the issue's own repo for a GitHub issue.
5. Replace the ticket's description (Jira) or body (GitHub, `gh issue edit <number> --body-file <file>` in the repo) with the groomer's output and add label `agent-groomed`. For a GitHub issue, its repo is fixed. For a Jira ticket, read the `## Repo` line:
   - a manifest name: first check `workhorse config <KEY> --repo <name>` succeeds; if it does not, treat the line as `Unsure`. Then make that the ticket's only `repo:` label (add `repo:<name>`, remove any other `repo:` label).
   - `Split` or `Unsure`: remove every `repo:` label, so a stale choice cannot start it. The groomer has put the question under Open questions.
   - `None`: not agent work. Remove any `repo:` label so it can never be started.
6. If the new description has open questions (anything but "None" under Open questions), a `## Repo` line of `Split`, `Unsure` or `None`, or (GitHub) a `## Repo` line other than its own repo, remove label `READY`: the ticket must not run until that is settled. Never add `READY`: the owner does that after checking, or `/workhorse:go` does it for tickets with no open questions.
7. Report each ticket touched with its link and its repo (or why it is not agent work), and list any open questions the groomer raised.

Labels on Jira go through the Atlassian connector; on GitHub issues through `workhorse label <KEY> --add ... --remove ...`, which creates labels the repo lacks. Write in Australian English with no em dashes.
