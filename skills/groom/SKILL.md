---
name: groom
description: Rewrite raw tickets (Jira or GitHub issues) into the workhorse template and route each one to its repo. Usage /workhorse:groom <JQL | keys, projects, repos>
---

Get tickets into agent-ready shape, each tied to the one repo it belongs in.

1. Resolve `$ARGUMENTS` with `workhorse targets $ARGUMENTS` (see the `/workhorse:go` skill, step 1) and fetch each ticket's summary, description, comments, links and labels: Jira through the Atlassian connector (prefer the claude.ai connector), GitHub issues with `gh issue view <number> --json title,body,comments,labels,url` run in the repo's `path` from `workhorse repos`.
2. Run `workhorse config` once: drop every Jira ticket whose project key is not under `projects`, and report it as outside workhorse's projects. Never edit those tickets. Run `workhorse repos --tracker jira` once: that is the manifest for Jira tickets. Jira tickets are never routed to a repo whose tracker is `github`.
3. For each remaining ticket, run the `workhorse:groomer` subagent with the ticket (including its labels) and the manifest: the Jira manifest for a Jira ticket, or just the issue's own repo for a GitHub issue.
4. Replace the ticket's description (Jira) or body (GitHub, `gh issue edit <number> --body-file <file>` in the repo) with the groomer's output and add label `agent-groomed`. For a GitHub issue that is all: its repo is fixed. For a Jira ticket, read the `## Repo` line:
   - a manifest name: make that the ticket's only `repo:` label (add `repo:<name>`, remove any other `repo:` label).
   - `Split` or `Unsure`: leave existing `repo:` labels alone and add none. The groomer has put the question under Open questions.
   - `None`: not agent work. Remove any `repo:` label so it can never be started.
   Never add `agent-ready`: the owner does that after checking, or `/workhorse:go` does it for tickets with no open questions.
5. Report each ticket touched with its link and its repo (or why it is not agent work), and list any open questions the groomer raised.

Labels on Jira go through the Atlassian connector; on GitHub issues through `workhorse label <KEY> --add ... --remove ...`, which creates labels the repo lacks. Write in Australian English with no em dashes.
