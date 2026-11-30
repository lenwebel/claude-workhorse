---
name: run
description: Start workhorse coordinator sessions for agent-ready Jira tickets. Usage /workhorse:run [JQL]
---

Start one background coordinator session per ready Jira ticket, within the parallel limit.

The `workhorse` CLI is on PATH (if not, it is `bin/workhorse` in this plugin's directory). `workhorse config` prints the settings; `workhorse config <KEY> --repo <name>` prints one ticket's settings in that repo; `workhorse repos` lists the repos.

1. Run `workhorse reap` to stop sessions whose tickets are already done.
2. JQL: use `$ARGUMENTS` if given. Otherwise `labels = "<readyLabel>" AND labels not in ("agent-working", "agent-done") AND statusCategory != Done ORDER BY priority DESC, created ASC`, with `readyLabel` from the config (default `agent-ready`).
3. Search Jira with the Atlassian connector (`searchJiraIssuesUsingJql`; prefer the claude.ai connector), requesting fields `summary,status,labels,issuelinks`. For each issue build `{ "key": "...", "labels": [...], "blockedBy": [...] }` with `labels` copied from the issue (its `repo:<name>` label picks the repo) where `blockedBy` has one `{ "key", "done" }` entry per link whose type's inward name is "is blocked by" and that has an `inwardIssue`, with `done` true when that issue's `status.statusCategory.key` is `done`.
4. Pipe the JSON array to `workhorse select`. Report every `skipped` entry with its reason. A repo reason (no `repo:` label, several, unknown, no testCommand) means the ticket needs grooming or a manifest fix.
5. For each `{ key, repo }` in `launch`, in order, run `workhorse launch <KEY> --repo <repo>`:
   - exit 0: transition the ticket to the project's `transitions.start` status and add label `agent-working`.
   - exit 3: it was refused (the reason is printed); report it and move on.
   - exit 1: the session did not start; Jira is untouched; report the error. "Workspace not trusted" means the owner must run `claude` once in that repo and accept the trust prompt.
6. Run `workhorse status` and show the table, followed by how to watch: `claude agents`, `claude attach <KEY>`, `claude logs <KEY>`.

Write in Australian English with no em dashes. Link every ticket you mention.
