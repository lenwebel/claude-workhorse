# claude-workhorse

An agent team that works Jira tickets. Each ready ticket gets its own background Claude Code session (a coordinator) in its own git worktree. The coordinator runs a security screen, developers (test-first), an independent tester, then opens a PR, runs a Codex review on it, handles GitHub Copilot review comments and red CI, and hands you a green PR with the Jira ticket in "In Review".

Design: [docs/superpowers/specs/2026-11-30-workhorse-design.md](docs/superpowers/specs/2026-11-30-workhorse-design.md). Spike notes on how Claude Code background sessions behave: [docs/spike-findings.md](docs/spike-findings.md).

## Requirements

- Claude Code 2.1.332 or later, signed in (`claude auth login`; for unattended use, `claude setup-token`)
- Codex CLI, signed in (`codex login`)
- `gh`, signed in, with push access to the target repos
- Node 22 or later
- The Atlassian connector in Claude Code (the claude.ai Atlassian connector is preferred)

## Install

```bash
git clone https://github.com/lenwebel/claude-workhorse.git ~/work/uwa/claude-workhorse
ln -sf ~/work/uwa/claude-workhorse/bin/workhorse ~/.local/bin/workhorse   # CLI on your PATH
cp ~/work/uwa/claude-workhorse/workhorse.config.example.json ~/work/uwa/claude-workhorse/workhorse.config.json
```

Load the plugin in the Claude session you drive workhorse from:

```bash
alias wh='claude --plugin-dir ~/work/uwa/claude-workhorse'
```

`npm link` also works if your npm global prefix is writable.

## Configure

Edit `workhorse.config.json`. Map each Jira project key to a local clone:

| Field | Meaning | Default |
|---|---|---|
| `readyLabel` | label that marks a ticket ready to run | `agent-ready` |
| `maxParallel` | tickets working towards a PR at once (tickets with an open PR do not count) | `3` |
| `maxReviewRounds` | review and fix rounds before a ticket is marked blocked | `3` |
| `copilotWaitMinutes` | how long to wait for a Copilot review each round | `10` |
| `projects.<KEY>.repo` | absolute path of the local clone | required |
| `projects.<KEY>.testCommand` | full test suite | required |
| `projects.<KEY>.baseBranch` | PR target | `main` |
| `projects.<KEY>.setupCommand` | run in each fresh worktree, with `PORT` set | none |
| `projects.<KEY>.copyFiles` | files copied from the main clone into each worktree, such as `.env` | `[]` |
| `projects.<KEY>.runCommand` | starts the app so the tester can try to break it (gets a per-ticket `PORT`) | none |
| `projects.<KEY>.transitions` | Jira statuses for start and finish | `In Progress` / `In Review` |

If a repo's tests share one service (a single local database, fixed ports), set `maxParallel` to `1` until that is solved.

**Trust each target repo once.** Background sessions refuse to start in a folder Claude Code has not trusted. Run `claude` in each repo and accept the trust prompt.

**Protect the base branch on GitHub**, with "do not allow bypassing" (`enforce_admins`) on. The agents use your `gh` login, so an admin bypass is their bypass too.

## Use

From any terminal, `workhorse go <JQL or keys>` opens a Claude session with the plugin loaded and runs `/workhorse:go`. Stay in it to watch, or exit; the coordinators keep running in the background.

Inside a `wh` session:

| Command | What it does |
|---|---|
| `/workhorse:go <JQL or keys>` | Groom the tickets, then run every one with no open questions. One command, no confirmation. Tickets with open questions are listed for you to answer. |
| `/workhorse:groom <JQL or keys>` | Rewrite tickets into the workhorse template (context, scope, out of scope, testable acceptance criteria, open questions). Adds `agent-groomed`. |
| `/workhorse:run [JQL]` | Start coordinators for ready tickets. Default: label `agent-ready`, not `agent-working` or `agent-done`, not Done. Skips tickets blocked by unfinished tickets and respects `maxParallel`. |

Labels: `agent-ready` (ready to run) → `agent-working` (a coordinator owns it) → `agent-done` (PR ready; `agent-ready` removed so it is never picked up again).

## Watch and step in

```bash
workhorse status        # one row per ticket: stage, round, session state, PR, last action
claude agents           # all background sessions; "blocked" means waiting for you
claude attach ABC-12    # watch live and type to the coordinator; ← returns to the list
claude logs ABC-12      # recent output without attaching
```

## Answering questions

A coordinator that needs you posts its questions as a Jira comment, asks them in its session and waits. Its session shows as `blocked` in `claude agents`, and a macOS notification ("ABC-12 needs you") appears after about a minute. Attach and answer, or send the answer from another Claude session to the session named after the ticket. The coordinator records the questions and your answers on the ticket.

## What a ticket goes through

1. setup: worktree reset to `origin/<baseBranch>`, branch renamed to the ticket key, `copyFiles` copied, `setupCommand` run
2. security: the ticket snapshot is screened for malicious or out-of-character instructions
3. planning, then developing (one developer at a time, test-first, small commits)
4. testing: an independent tester checks every acceptance criterion and tries to break the change
5. pr-review: PR opened; each round runs Codex review (posted as a PR comment), waits for Copilot and CI, triages findings against a "material problems only" bar, fixes, pushes, and replies to and resolves every Copilot thread
6. done: CI green, Jira moved to `transitions.done` with the PR link, session stops itself

A ticket that cannot continue is `blocked`: it says why on Jira and in its session, and waits for you.

## Clean up

```bash
workhorse cleanup       # for merged or closed PRs: remove the session and its worktree
```

`claude rm` refuses to delete a worktree with unpushed commits; cleanup leaves those and tells you.

## Guardrails

A PreToolUse hook blocks `gh pr merge`, force pushes, remote branch deletion and pushes to `main`, `master` or the project's base branch, including through `git -C`, `-c` and other global options. Pushes it cannot parse are blocked. Nothing else is locked down: you control the backlog.

## Other CLI commands

Used by the agents, also handy by hand: `workhorse config [KEY]`, `workhorse stage`, `workhorse select`, `workhorse launch <KEY>`, `workhorse setup <KEY>`, `workhorse port <KEY>`, `workhorse reap`, `workhorse pr-threads <url>`, `workhorse pr-reviews <url>`, `workhorse pr-reply <threadId> --body <text>`, `workhorse wait-checks <url>`, `workhorse wait-copilot <url> --since <time>`, `workhorse codex-review <KEY>`. Run `workhorse` with no arguments for usage.

## Development

```bash
npm test
```

Zero dependencies. Every external command goes through an injected runner, so tests never call `claude`, `gh`, `git` or `codex`.
