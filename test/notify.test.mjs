import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyCommand } from '../lib/notify.mjs';

const ticketCwd = '/r/.claude/worktrees/ABC-12';
const found = (path) => () => path;
const missing = () => null;

test('sessions outside a ticket worktree never notify', () => {
  assert.equal(notifyCommand({ cwd: '/Users/me/work/app', message: 'waiting' }, found('/x/terminal-notifier')), null);
  assert.equal(notifyCommand({}, found('/x/terminal-notifier')), null);
});

test('a worktree name that is not a plain Jira key never notifies', () => {
  const cwd = '/r/.claude/worktrees/ABC-1"; rm -rf ~; "';
  assert.equal(notifyCommand({ cwd }, found('/x/terminal-notifier')), null);
  assert.equal(notifyCommand({ cwd: '/r/.claude/worktrees/notify-fix' }, found('/x/terminal-notifier')), null);
});

test('with terminal-notifier, a click opens claude attach for the ticket in Terminal', () => {
  const cmd = notifyCommand({ cwd: ticketCwd, message: 'Claude is waiting for your input' }, found('/x/terminal-notifier'));
  assert.equal(cmd.cmd, '/x/terminal-notifier');
  const arg = (flag) => cmd.args[cmd.args.indexOf(flag) + 1];
  assert.equal(arg('-title'), 'ABC-12 needs you');
  assert.equal(arg('-message'), 'Claude is waiting for your input');
  assert.equal(arg('-group'), 'workhorse-ABC-12');
  assert.match(arg('-execute'), /do script "claude attach ABC-12"/);
  assert.match(arg('-execute'), /tell application "Terminal" to activate/);
});

test('a message that starts with a dash is not read as a terminal-notifier flag', () => {
  const cmd = notifyCommand({ cwd: ticketCwd, message: '-remove ALL' }, found('/x/terminal-notifier'));
  assert.equal(cmd.args[cmd.args.indexOf('-message') + 1], '\\-remove ALL');
});

test('without terminal-notifier, falls back to an osascript notification', () => {
  const cmd = notifyCommand({ cwd: ticketCwd, message: 'say "hi"' }, missing);
  assert.equal(cmd.cmd, 'osascript');
  assert.deepEqual(cmd.args, ['-e', 'display notification "say \\"hi\\"" with title "ABC-12 needs you"']);
});

test('a missing message uses the default wording', () => {
  const cmd = notifyCommand({ cwd: ticketCwd }, missing);
  assert.match(cmd.args[1], /^display notification "Claude is waiting for your input"/);
});
