---
name: run
description: Start workhorse coordinator sessions for agent-ready tickets (Jira and GitHub issues). Usage /workhorse:run [JQL]
---

Start one background coordinator session per ready ticket, within the parallel limit.

When `/workhorse:go` hands you an exact list of tickets, use only that list: skip the default Jira query in step 2 and `workhorse issues --ready` in step 3, and never search a tracker the list has no tickets from.

The `workhorse` CLI is on PATH (if not, it is `bin/workhorse` in this plugin's directory). `workhorse config` prints the settings; `workhorse config <KEY> --repo <name>` prints one ticket's settings in that repo; `workhorse repos` lists the repos.

1. Run `workhorse reap` to stop sessions whose tickets are already done.
2. Jira: JQL from `$ARGUMENTS` if given. Otherwise, if `workhorse config` lists any `projects`, `labels = "<readyLabel>" AND labels not in ("agent-working", "agent-done") AND statusCategory != Done ORDER BY priority DESC, created ASC`, with `readyLabel` from the config (default `agent-ready`). Search with the Atlassian connector (`searchJiraIssuesUsingJql`; prefer the claude.ai connector), requesting fields `summary,status,labels,priority,issuelinks`. For each issue build `{ "key": "...", "labels": [...], "priority": "<priority name>", "blockedBy": [...] }` with `labels` copied from the issue (its `repo:<name>` label picks the repo) where `blockedBy` has one `{ "key", "done" }` entry per link whose type's inward name is "is blocked by" and that has an `inwardIssue`, with `done` true when that issue's `status.statusCategory.key` is `done`.
3. GitHub: unless `$ARGUMENTS` is a JQL query, add `workhorse issues --ready` (open issues labelled `readyLabel` in every repo with `"tracker": "github"`, not `agent-working` or `agent-done`). The `/workhorse:go` skill instead passes the exact issues to run. Each entry already has `key`, `labels`, `priority` and `blockedBy` (from GitHub issue dependencies); pass them through as they are.
4. Pipe the combined JSON array to `workhorse select`. It orders tickets by priority across both trackers. Report every `skipped` entry with its reason. A repo reason (no `repo:` label, several, unknown, no testCommand, wrong tracker) means the ticket needs grooming or a manifest fix.
5. For each `{ key, repo }` in `launch`, in order, run `workhorse launch <KEY> --repo <repo>`:
   - exit 0: Jira: transition the ticket to the project's `transitions.start` status and add label `agent-working`. GitHub: `workhorse label <KEY> --add agent-working`.
   - exit 3: it was refused (the reason is printed); report it and move on.
   - exit 1: the session did not start; the ticket is untouched; report the error. "Workspace not trusted" means the owner must run `claude` once in that repo and accept the trust prompt.
6. Run `workhorse status` and show the table, followed by how to watch: `claude agents`, `claude attach <KEY>`, `claude logs <KEY>`, and how to answer questions: `workhorse questions`, `workhorse answer <KEY>`.

Write in Australian English with no em dashes. Link every ticket you mention.
