import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { checkCommand } from '../lib/guard.mjs';
import { ticketFromCwd } from '../lib/ticket.mjs';

const opts = { currentBranch: 'ABC-1', protectedBranches: ['main', 'master'] };
const onMain = { ...opts, currentBranch: 'main' };

const denied = [
  ['gh pr merge 12 --squash', opts, 'merge'],
  ['git push origin main', opts, 'push to protected branch'],
  ['git push origin HEAD:main', opts, 'push to protected branch'],
  ['git push origin HEAD:refs/heads/main', opts, 'push to protected branch'],
  ['git push -f origin ABC-1', opts, 'force push'],
  ['git push --force-with-lease', opts, 'force push'],
  ['git push --force-with-lease=ABC-1 origin ABC-1', opts, 'force push'],
  ['git push origin +ABC-1', opts, 'force push'],
  ['git push origin :old-branch', opts, 'delete remote branch'],
  ['git push --delete origin old-branch', opts, 'delete remote branch'],
  ['git push origin -d old-branch', opts, 'delete remote branch'],
  ['cd repo && git push origin main', opts, 'push after cd'],
  ['git push', onMain, 'push to protected branch'],
  ['git push origin', onMain, 'push to protected branch'],
  ['git -C . push --force origin ABC-1', opts, 'force push'],
  ['git -c push.default=current push origin main', opts, 'push to protected branch'],
  ['GIT_TRACE=1 git push -f', opts, 'force push'],
  ['git --no-pager push origin HEAD:main', opts, 'push to protected branch'],
  ['git push origin $(git branch --show-current):main', opts, 'unparseable push'],
  ['git push origin "unbalanced', opts, 'unparseable push'],
  ['git push origin ABC-1:master', opts, 'push to protected branch'],
];

for (const [cmd, o, rule] of denied) {
  test(`denies: ${cmd}`, () => {
    const r = checkCommand(cmd, o);
    assert.equal(r.deny, true, `expected deny for ${cmd}`);
    assert.match(r.reason, new RegExp(rule.replace(/[+]/g, '\\+')));
  });
}

const allowed = [
  'git push -u origin ABC-1',
  'git push -u origin HEAD',
  'git push',
  'git status && git log',
  'echo "git push origin main"',
  'gh pr create --fill',
  'gh pr view 12',
  'git commit -m "do not git push origin main"',
];

for (const cmd of allowed) {
  test(`allows: ${cmd}`, () => {
    assert.deepEqual(checkCommand(cmd, opts), { deny: false });
  });
}

test('ticketFromCwd reads the worktree name', () => {
  assert.equal(ticketFromCwd('/r/.claude/worktrees/ABC-12'), 'ABC-12');
  assert.equal(ticketFromCwd('/r/.claude/worktrees/ABC-12/src/lib'), 'ABC-12');
  assert.equal(ticketFromCwd('/r/src'), null);
});

test('hook entry prints deny JSON', () => {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: '.' });
  const res = spawnSync('node', ['hooks/guard.mjs'], { input, encoding: 'utf8' });
  assert.equal(res.status, 0);
  const out = JSON.parse(res.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /protected branch/);
});

test('hook entry is silent for allowed commands and bad input', () => {
  const ok = spawnSync('node', ['hooks/guard.mjs'], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: '.' }), encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '');
  const bad = spawnSync('node', ['hooks/guard.mjs'], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
});

// Final review fixes
const reviewDenied = [
  ['git push origin m\\ain', opts, 'protected branch'],
  ['gh pr m\\erge 12', opts, 'merge'],
  ['echo "$(git push origin main)"', opts, 'unparseable'],
  ['echo `gh pr merge 3`', opts, 'unparseable'],
  ['git push --all origin', opts, 'bulk push'],
  ['git push --mirror origin', opts, 'bulk push'],
  ['git push --prune origin ABC-1', opts, 'bulk push'],
  ['cd /other/repo && git push origin HEAD', opts, 'push after cd'],
  ['git -C /other/repo push origin HEAD', opts, 'push in another directory'],
];
for (const [cmd, o, rule] of reviewDenied) {
  test(`review: denies ${cmd}`, () => {
    const r = checkCommand(cmd, o);
    assert.equal(r.deny, true, `expected deny for ${cmd}`);
    assert.match(r.reason, new RegExp(rule));
  });
}
test('review: still allows harmless substitution and -C .', () => {
  assert.deepEqual(checkCommand('echo "$(date)" && git -C . push -u origin ABC-1', opts), { deny: false });
  assert.deepEqual(checkCommand('git commit -m "$(cat msg.txt)"', opts), { deny: false });
});

test('hook entry protects the base branch of the repo recorded for the ticket', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wh-guard-'));
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.claude', 'worktrees', 'ABC-1'), { recursive: true });
  mkdirSync(join(dir, 'home', 'runs'), { recursive: true });
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'x', baseBranch: 'dev' } } }));
  writeFileSync(join(dir, 'home', 'runs', 'ABC-1.json'), JSON.stringify({ key: 'ABC-1', stage: 'developing', repo: 'app' }));
  const env = { ...process.env, WORKHORSE_CONFIG: join(dir, 'c.json'), WORKHORSE_HOME: join(dir, 'home') };
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin dev' }, cwd: join(repo, '.claude', 'worktrees', 'ABC-1') });
  const res = spawnSync('node', ['hooks/guard.mjs'], { input, encoding: 'utf8', env });
  assert.match(JSON.parse(res.stdout).hookSpecificOutput.permissionDecisionReason, /protected branch/);
});
