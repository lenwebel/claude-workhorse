// The ticket key a session works on is the name of its worktree directory:
// <repo>/.claude/worktrees/<KEY>. Environment variables are not reliable in
// background sessions (see docs/spike-findings.md).
export function ticketFromCwd(cwd) {
  const m = /\/\.claude\/worktrees\/([^/]+)/.exec(String(cwd ?? ''));
  return m ? m[1] : null;
}
