# Workhorse: agent team for Jira tickets

Date: 2026-11-30
Status: draft, awaiting owner approval

## Intent

Clear Jira tickets autonomously. The owner curates and verifies the backlog;
workhorse turns each ready ticket into a reviewed, tested pull request without
anyone driving it, while letting the owner watch any ticket live and step in.

## Goals

- One coordinator agent per ticket, each in its own git worktree and branch.
- Each coordinator runs subagents: security screen, developer (TDD), test agent
  (confirms tests, tries to break the app), then opens the PR and runs a Codex
  review on it, also handling GitHub Copilot auto-review comments when present.
- Reviewers act on material problems only: no nitpicks, no remote edge cases.
- Finished ticket = an open PR with green CI awaiting human review, Jira ticket
  moved to "In Review" with the PR link and a summary comment; the session then
  terminates.
- Owner can see all tickets at a glance, attach to any one live, type into it,
  and answer coordinator questions.
- A separate grooming agent that gets raw tickets into agent-ready shape.
- Built on Claude Code's native features (the "cheaper path"), not a custom service.

## Non-goals

- Merging PRs or deploying. A human merges.
- A web dashboard. Terminal views are enough for now.
- Scheduled/automatic runs. Runs are started manually; scheduling can come later
  because the entry point is a single command.
- Heavy sandboxing or permission lockdown. The owner controls the backlog.

## Anti-goals (failure even if it "works")

- Agents overwriting each other's work or pushing to the base branch.
- A ticket silently stalling: every stop must be visible (blocked state,
  notification, Jira comment).
- Agents guessing on ambiguous requirements instead of asking.
- Unbounded loops burning tokens (review/fix rounds are capped).

## Constraints and facts verified on this machine

- Claude Code 2.1.332 supports native background sessions:
  `claude --bg`, `-n/--name`, `-w/--worktree [name]`, `--agent`, `--plugin-dir`,
  `--permission-mode`, `claude agents [--json]` (lists sessions with a
  `state`, e.g. `blocked` when waiting on the user), `claude attach <id|name>`,
  `claude logs`, `claude stop`, `claude rm` (removes session and its worktree).
- A Claude Code subagent cannot start its own subagents. So each coordinator
  must be a top-level session, not a subagent.
- Codex CLI 0.167 has `codex review --base <branch>` (non-interactive review).
- `gh`, `git`, `jq`, `tmux` installed. Jira is reachable via the Atlassian MCP
  connector (no Jira API token needed).

## Approaches considered

- **A. Launcher plus one Claude session per ticket (chosen).** A launcher picks
  tickets from Jira and starts a separate Claude session per ticket running the
  coordinator agent. Matches the agent graph exactly, isolates tickets,
  needs no open session, easy to schedule later. Cost: a small launcher to keep.
- **B. Claude Code Workflow script.** One session runs a scripted pipeline per
  ticket. Built-in progress view and resume, but the pipeline is fixed (no real
  coordinator judgement) and it needs a live session. Rejected.
- **C. Standalone Claude Agent SDK service.** Most control, most code. Rejected:
  not the cheaper path.

Within A, the owner chose **watch and step in**: coordinators run as
interactive sessions the owner can attach to and type into. Originally sketched
on tmux; native `claude --bg` background sessions do this out of the box, so
tmux is dropped (builder's call, see below).

## Design

### Packaging

The workhorse repo is a Claude Code **plugin** (agents, skills, hooks) plus a
small `bin/workhorse` shell script. Sessions load it with
`--plugin-dir <workhorse>`, so nothing is installed into target repos or the
user's global config.

```
workhorse/
  .claude-plugin/plugin.json
  agents/        coordinator, security, groomer, developer, tester, reviewer
  skills/        run, groom, go (invoked as /workhorse:run, /workhorse:groom, /workhorse:go)
  hooks/         guardrails + notifications
  bin/workhorse  status / watch / cleanup helpers
  workhorse.config.json
```

### Config (`workhorse.config.json`)

```json
{
  "readyLabel": "agent-ready",
  "maxParallel": 3,
  "maxReviewRounds": 3,
  "copilotWaitMinutes": 10,
  "projects": {
    "ABC": {
      "repo": "/abs/path/to/repo",
      "baseBranch": "main",
      "setupCommand": "npm ci",
      "copyFiles": [".env"],
      "testCommand": "npm test",
      "runCommand": "npm run dev",
      "transitions": { "start": "In Progress", "done": "In Review" }
    }
  }
}
```

Jira project key maps to a local repo. Tickets in unmapped projects are skipped
with a message.

Fresh worktrees have no env files or dependencies (builder's call, owner has not
specified target repos yet): the coordinator copies `copyFiles` from the main
checkout into the worktree and runs `setupCommand` before any work. The tester
only runs the app if `runCommand` is set, passing a per-session `PORT` derived
from the ticket so parallel sessions do not clash. Repos whose tests share a
single service (one local database, fixed ports) should set `maxParallel` to 1
until that is solved.

### Flow

1. **Grooming (separate, before work).** `/workhorse:groom <JQL or keys>` runs
   the groomer agent over raw tickets: rewrites each into a standard template
   (context, scope, out of scope, acceptance criteria as testable statements,
   open questions), keeping the original text under an "Original" heading, and
   adds label `agent-groomed`. The owner verifies and swaps it to `agent-ready`.
   The groomer never adds `agent-ready` itself.
2. **Run.** `/workhorse:run [JQL]` (default JQL: ready label, not in progress)
   in a Claude session in the workhorse folder. It queries Jira via MCP, skips
   tickets whose Jira "is blocked by" links point at tickets not yet Done
   (merged), caps at `maxParallel` minus sessions still working towards a PR
   (working or blocked before the PR stage; sessions with an open PR do not
   count), and for each ticket:
   - transitions it to `start` and adds label `agent-working` (so a second run
     will not pick it up);
   - in the mapped repo, starts
     `claude --bg -n <KEY> -w <KEY> --plugin-dir <workhorse> --agent coordinator
     --permission-mode bypassPermissions "<ticket brief>"`
     (exact flag combination verified first, see Builder notes).
   Tickets beyond the cap wait for the next run.
2a. **Groom and run in one go.** `/workhorse:go <JQL or keys>` grooms the
   tickets (as in 1), then labels `agent-ready` and runs (as in 2) every ticket
   whose grooming left no open questions, with no confirmation step (owner's
   decision: the groomer works from the owner's requirements). Tickets with
   open questions are groomed but not run; the command lists them with their
   questions so the owner can answer on the ticket and rerun.
3. **Coordinator, per ticket, inside its worktree:**
   1. Read the ticket (description, acceptance criteria, comments, links) and
      save a snapshot to the stage file. The coordinator works from this
      snapshot.
   2. **Security** subagent screens the snapshot for malicious or
      out-of-character instructions (exfiltration, credential access, touching
      unrelated systems). Flag = stop, Jira comment, ask the owner. Any Jira
      content read later in the run (new comments) is screened before use.
   3. Plan: split into ordered tasks. Developers work **one at a time** in the
      shared worktree to avoid intra-ticket conflicts.
   4. **Developer** subagent per task: TDD (failing test first), small commits.
   5. **Tester** subagent: runs the full test command, checks every acceptance
      criterion, runs the app where feasible and tries to break it
      (realistic bad input and misuse, adversarial tests), within the review
      bar below. Failures go back to a developer.
   6. Push branch, `gh pr create` against `baseBranch` with summary, test
      evidence and Jira link (Jira stays in `start` for now).
   7. **PR review and CI loop.** On the open PR, in rounds (at most
      `maxReviewRounds`):
      - run `codex review --base <baseBranch>` and post its findings as one PR
        comment, so there is a record;
      - collect GitHub Copilot review comments if Copilot auto-review is on
        for the repo (wait up to `copilotWaitMinutes` for its review to appear;
        if none appears, carry on without it);
      - wait for CI (`gh pr checks --watch`);
      - the **reviewer** subagent triages Codex findings, Copilot comments and
        CI failures against the review bar below; material items go to a
        developer, who fixes and pushes;
      - reply to every Copilot comment (fixed, with commit, or declined, with a
        one-line reason) and resolve the thread.
      The loop ends when CI is green and no material findings remain. Cap hit =
      blocked (Jira comment, wait for the owner).
   8. Transition the ticket to `done` (In Review), remove `agent-working` and
      `agent-ready`, add `agent-done` (so it is never picked up again),
      comment on Jira with PR link and summary. Set stage `done` and
      **terminate the session**. Human PR review comments
      are not handled automatically; the owner can reopen the session with
      `claude attach <KEY>` (conversation is kept) and ask.

   **Review bar (reviewer and tester).** Act only on material problems: wrong
   behaviour against the acceptance criteria, real bugs on realistic inputs,
   security issues, broken or missing tests for the change, CI failures, and
   clear violations of the repo's own conventions. Do not act on style
   preferences, naming quibbles, speculative refactors, or remote edge cases
   that need unrealistic inputs or conditions. Declined items get a one-line
   reason, not a debate. The tester applies the same bar when trying to break
   the app: realistic misuse and bad input, not contrived scenarios.

4. **Cleanup.** `bin/workhorse cleanup` runs `claude rm` for sessions whose PRs
   are merged or closed (removes worktree, keeps conversation).

### Watching and stepping in

- `claude agents`: native list of all sessions with state (working, blocked,
  done). `bin/workhorse status` adds the stage per ticket by joining
  `claude agents --json` with a per-ticket stage file the coordinator writes
  (`~/.workhorse/runs/<KEY>.json`: stage, review round, last action, PR URL).
- `claude attach <KEY>`: watch live and type into the coordinator.
  `claude logs <KEY>` for recent output without attaching.
- Jira comments at milestones only: started, blocked with a question, PR opened.

### Questions from coordinators

- Subagents never ask the owner directly; they return questions to the
  coordinator.
- The coordinator batches its questions, asks them in its own session and
  waits. The session shows as `blocked` in `claude agents`.
- A Notification hook raises a macOS notification ("ABC-123 needs you") and the
  coordinator posts the question as a Jira comment.
- The owner attaches and answers. The coordinator records the Q&A in a Jira
  comment so the decision lives with the ticket.
- Grooming front-loads most questions, so mid-ticket questions should be rare.

### Guardrails (kept deliberately minimal)

- A PreToolUse hook denies: pushing to `baseBranch`, force-pushing,
  `gh pr merge`, and deleting remote branches.
- Workhorse passes no production credentials into sessions.
- Nothing else is locked down (owner's decision).

### Failure handling

- Round cap hit, tests still failing, or unrecoverable error: coordinator stops,
  sets stage `blocked`, comments on Jira, leaves the worktree intact for
  inspection, and waits (so the owner can attach and steer).

## Left to the builder

- Exact agent prompts and model choice per agent (default: session model for
  all; consider a cheaper model for security screen and reviewer triage).
- Ticket brief format passed to the coordinator.
- Status file schema details and `bin/workhorse status` output layout.
- Which Atlassian connector background sessions use (prefer the claude.ai
  connector; the local `atlassian` server is on a deprecated endpoint).
- tmux dropped in favour of native background sessions.

## Builder notes: verify first

Before building on them, spike these with a throwaway repo:

1. `claude --bg` combined with `-w`, `-n`, `--plugin-dir`, `--agent` and an
   initial prompt starts in the worktree with the plugin's agents available, and
   the plugin agent name the `--agent` flag expects.
2. Background sessions can reach the Atlassian MCP connector.
3. `claude agents --json` reports `blocked` when a coordinator waits on input,
   and the Notification hook fires in a background session.
4. `codex review --base` works from inside a worktree and its output is
   parseable enough for triage.
5. Reading and replying to Copilot review comments and resolving threads via
   `gh api` (GraphQL for thread resolution), and detecting whether Copilot
   auto-review is on for a repo.
6. How a background session terminates itself cleanly once its stage is `done`
   (exiting the session vs `claude stop <id>` from a Stop hook or from
   `bin/workhorse`), and that `claude attach` can reopen it afterwards.
