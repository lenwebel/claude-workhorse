# Spike findings (Task 1)

Run on 2026-11-30 with Claude Code 2.1.332, Codex CLI 0.167.0, gh 2.95.0.

## Launch (`claude --bg -n KEY -w KEY --plugin-dir P --agent workhorse:coordinator --permission-mode bypassPermissions "<brief>"`)

- Works. Prints `backgrounded · <short id> · <name>` on the first line.
- `--agent workhorse:coordinator` (plugin-prefixed) is the accepted name. The
  launcher may print `warning: no agent named 'workhorse:coordinator'`; the
  session still runs the plugin agent. Harmless.
- **Requires workspace trust for the exact repo path.** Untrusted repo:
  `Workspace not trusted. Run claude in <path> once and accept the trust
  prompt, then retry.` Trust of a parent folder is not inherited. Every target
  repo must be opened with `claude` once before workhorse can launch into it.
- Worktree path: `<repo>/.claude/worktrees/<KEY>`. Branch: `worktree-<KEY>`.
  Start commit: `origin/<default branch>`, not local `HEAD`.
- **Environment variables set on the launch command are not reliable per
  session.** Background sessions run under a shared supervisor: a later
  session's hooks saw `WORKHORSE_TICKET` from the first session launched.
  Ticket key must be derived from the worktree directory name, and the CLI
  must be called by absolute path, not via `PATH` or env.

## Session state (`claude agents --json --all`)

- Fields: `id` (8 chars), `name`, `kind`, `cwd`, `startedAt`, `sessionId`,
  `state`, `status`.
- `state`: `working` (busy or finished its turn), `blocked` (waiting for user
  input), `stopped`. `status`: `idle` or null. A session that finished its turn
  without asking shows `state: working, status: idle`.
- `claude stop` and `claude rm` accept the id only; a name gives
  `No session matching`. `claude logs` and `claude attach` accept the name.
- Plugin hooks and the user's own global hooks both run inside the sessions
  (a user worktree-guard hook refused chained `git` commands).

## Hooks

- PreToolUse deny JSON is honoured under `bypassPermissions`.
- Notification fires about 60 s after the session starts waiting:
  `{"notification_type":"idle_prompt","message":"Claude is waiting for your input"}`.
- Stop hook stdin has `session_id` (full UUID) and `cwd`. A detached
  `claude stop <first 8 chars>` from the Stop hook stops the session cleanly
  (`state: stopped`, worktree kept).

## Talking to a running session

- `claude attach <name>` (interactive).
- Another Claude session can send it a message (SendMessage to the session
  name); it is delivered as a user turn. Useful for answering questions without
  attaching.

- A session that starts a Bash command with `run_in_background: true` and
  then ends its turn wakes up when the command exits, and acts on its output
  (checked 2026-11-30 with a 45 s `sleep`). While the command runs, `claude
  agents` shows the session as `working`/`busy`, not `blocked`, so the idle
  Notification hook cannot be relied on: `workhorse stage KEY blocked` raises
  the notification itself, and `workhorse wait-answer` is how a blocked
  coordinator waits for answers.

## Atlassian

- Both connectors are available in background sessions: `mcp__claude_ai_Atlassian_MCP__*`
  and the local `mcp__atlassian__*` (deprecated V1 endpoint). Prefer the
  claude.ai connector.

## Skills

- Plugin skills are invoked as `/workhorse:<skill>` (`/workhorse:ping` worked).

## Codex (`codex review --base main </dev/null`, inside a worktree)

- Works from a worktree. Exit 0. stdout is a trace (header, exec blocks, git
  noise) followed by a line `codex` and then the final review text. The review
  text is everything after the last line that is exactly `codex`.

## GitHub

- Review threads GraphQL query from the plan works; `id` like `PRRT_...`.
- `addPullRequestReviewThreadReply` and `resolveReviewThread` work.
- Copilot login: REST reviews `copilot-pull-request-reviewer[bot]`, GraphQL
  threads `copilot-pull-request-reviewer`. Copilot posts review-level bodies
  (`<!-- ccr-overview-v2 -->` overview) with `state: COMMENTED`.
- `gh pr checks <url> --json name,state,bucket` before any checks register:
  exit 1, stderr `no checks reported on the '<branch>' branch`.
