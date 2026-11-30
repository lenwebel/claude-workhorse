import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyCommand as realNotifyCommand, blockedNotification } from '../lib/notify.mjs';

const ticketCwd = '/r/.claude/worktrees/ABC-12';
const found = (path) => () => path;
const missing = () => null;
const blocked = { stage: 'blocked', lastAction: 'needs a decision', questions: 'Which colour?' };
const notifyCommand = (input, finder, stage = blocked) => realNotifyCommand(input, finder, () => stage, '/p/wh');

test('sessions outside a ticket worktree never notify', () => {
  assert.equal(notifyCommand({ cwd: '/Users/me/work/app', message: 'waiting' }, found('/x/terminal-notifier')), null);
  assert.equal(notifyCommand({}, found('/x/terminal-notifier')), null);
});

test('a worktree name that is not a plain Jira key never notifies', () => {
  const cwd = '/r/.claude/worktrees/ABC-1"; rm -rf ~; "';
  assert.equal(notifyCommand({ cwd }, found('/x/terminal-notifier')), null);
  assert.equal(notifyCommand({ cwd: '/r/.claude/worktrees/notify-fix' }, found('/x/terminal-notifier')), null);
});

test('with terminal-notifier, a click opens the answer prompt for the ticket in Terminal', () => {
  const cmd = notifyCommand({ cwd: ticketCwd, message: 'Claude is waiting for your input' }, found('/x/terminal-notifier'));
  assert.equal(cmd.cmd, '/x/terminal-notifier');
  const arg = (flag) => cmd.args[cmd.args.indexOf(flag) + 1];
  assert.equal(arg('-title'), 'ABC-12 needs you');
  assert.equal(arg('-message'), 'Which colour?');
  assert.equal(arg('-group'), 'workhorse-ABC-12');
  assert.match(arg('-execute'), /do script \(quoted form of "\/p\/wh\/bin\/workhorse"\) & " answer ABC-12"/);
  assert.match(arg('-execute'), /tell application "Terminal" to activate/);
});

test('only a blocked ticket notifies: an idle coordinator waiting on CI stays quiet', () => {
  assert.equal(notifyCommand({ cwd: ticketCwd }, found('/x/terminal-notifier'), { stage: 'pr-review' }), null);
  assert.equal(notifyCommand({ cwd: ticketCwd }, found('/x/terminal-notifier'), null), null);
});

test('GitHub issue keys notify too', () => {
  const cmd = notifyCommand({ cwd: '/r/.claude/worktrees/shop-7' }, missing);
  assert.match(cmd.args[1], /with title "shop-7 needs you"/);
});

test('the message counts numbered questions and leads with the first', () => {
  const cmd = blockedNotification('ABC-1', { stage: 'blocked', questions: '1. Red or blue?\n2. Which page?' }, missing);
  assert.match(cmd.args[1], /^display notification "2 questions\. 1\. Red or blue\?"/);
  const why = blockedNotification('ABC-1', { stage: 'blocked', lastAction: 'setup failed' }, missing);
  assert.match(why.args[1], /^display notification "setup failed"/);
});

test('a plugin path with spaces is quoted; one with quotes falls back to workhorse on PATH', () => {
  const spaced = blockedNotification('ABC-1', blocked, found('/x/terminal-notifier'), '/Users/me/My Tools/wh');
  assert.match(spaced.args[spaced.args.indexOf('-execute') + 1], /do script \(quoted form of "\/Users\/me\/My Tools\/wh\/bin\/workhorse"\) & " answer ABC-1"/);
  const cmd = blockedNotification('ABC-1', blocked, found('/x/terminal-notifier'), '/p/my "wh"');
  assert.match(cmd.args[cmd.args.indexOf('-execute') + 1], /do script "workhorse" & " answer ABC-1"/);
});

test('a question that starts with a dash is not read as a terminal-notifier flag', () => {
  const cmd = notifyCommand({ cwd: ticketCwd }, found('/x/terminal-notifier'), { stage: 'blocked', questions: '-remove ALL' });
  assert.equal(cmd.args[cmd.args.indexOf('-message') + 1], '\\-remove ALL');
});

test('without terminal-notifier, falls back to an osascript notification', () => {
  const cmd = notifyCommand({ cwd: ticketCwd }, missing, { stage: 'blocked', questions: 'say "hi"' });
  assert.equal(cmd.cmd, 'osascript');
  assert.deepEqual(cmd.args, ['-e', 'display notification "say \\"hi\\"" with title "ABC-12 needs you"']);
});
