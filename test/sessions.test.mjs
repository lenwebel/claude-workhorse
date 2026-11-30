import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { listSessions, statusRows, formatTable, reap, cleanup, selfStopId } from '../lib/sessions.mjs';
import { readStage, writeStage } from '../lib/stage.mjs';
import { useTempHome } from './helpers.mjs';

beforeEach(() => { useTempHome(); });

function fakeRun(handler) {
  const calls = [];
  const fn = (cmd, args, opts) => { calls.push([cmd, ...args]); return { status: 0, stdout: '', stderr: '', ...(handler(cmd, args) ?? {}) }; };
  fn.calls = calls;
  return fn;
}
const st = (key, stage, extra = {}) => ({ key, stage, round: 0, lastAction: '', prUrl: null, ...extra });
const sess = (name, id, state, status = null, startedAt = 1) => ({ name, id, state, status, startedAt });

test('listSessions parses claude agents json', () => {
  const run = fakeRun(() => ({ stdout: JSON.stringify([{ id: 'a1', name: 'ABC-1', state: 'blocked', status: 'idle', startedAt: 5, kind: 'background' }]) }));
  assert.deepEqual(listSessions(run), [{ id: 'a1', name: 'ABC-1', state: 'blocked', status: 'idle', startedAt: 5 }]);
  assert.deepEqual(run.calls[0], ['claude', 'agents', '--json', '--all']);
});

test('status works when claude agents fails', () => {
  assert.equal(listSessions(fakeRun(() => ({ status: 1 }))), null);
  assert.equal(listSessions(fakeRun(() => ({ stdout: 'not json' }))), null);
  const rows = statusRows([st('ABC-1', 'testing', { round: 2 })], null);
  assert.equal(rows[0].session, 'unknown');
  assert.equal(rows[0].stage, 'testing');
  assert.equal(rows[0].round, 2);
});

test('duplicate names use latest session', () => {
  const rows = statusRows([st('ABC-1', 'developing')], [sess('ABC-1', 'old', 'stopped', null, 1), sess('ABC-1', 'new', 'blocked', 'idle', 2)]);
  assert.equal(rows[0].session, 'blocked');
});

test('a finished turn shows as idle', () => {
  const rows = statusRows([st('ABC-1', 'done')], [sess('ABC-1', 'x', 'working', 'idle')]);
  assert.equal(rows[0].session, 'idle');
});

test('no session -> none, rows sorted by key', () => {
  const rows = statusRows([st('ABC-2', 'queued'), st('ABC-1', 'queued')], []);
  assert.deepEqual(rows.map((r) => [r.key, r.session]), [['ABC-1', 'none'], ['ABC-2', 'none']]);
});

test('formatTable has a header and one line per row', () => {
  const out = formatTable(statusRows([st('ABC-1', 'pr-review', { prUrl: 'https://github.com/o/r/pull/3', lastAction: 'codex review posted' })], []));
  const lines = out.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^TICKET\s+STAGE\s+ROUND\s+SESSION\s+PR\s+LAST ACTION$/);
  assert.match(lines[1], /ABC-1\s+pr-review\s+0\s+none\s+https:\/\/github.com\/o\/r\/pull\/3\s+codex review posted/);
});

test('reap stops only done sessions still running', () => {
  const run = fakeRun(() => ({}));
  const stopped = reap({
    stages: [st('ABC-1', 'done'), st('ABC-2', 'developing'), st('ABC-3', 'done')],
    sessions: [sess('ABC-1', 'id1', 'working', 'idle'), sess('ABC-2', 'id2', 'working', 'idle'), sess('ABC-3', 'id3', 'stopped')],
    run,
  });
  assert.deepEqual(stopped, ['ABC-1']);
  assert.deepEqual(run.calls, [['claude', 'stop', 'id1']]);
});

test('reap does nothing without session data', () => {
  assert.deepEqual(reap({ stages: [st('ABC-1', 'done')], sessions: null, run: fakeRun(() => ({})) }), []);
});

test('cleanup removes merged and closed only', () => {
  writeStage('ABC-1', { stage: 'done', prUrl: 'https://github.com/o/r/pull/1' });
  writeStage('ABC-2', { stage: 'done', prUrl: 'https://github.com/o/r/pull/2' });
  const run = fakeRun((cmd, args) => {
    if (cmd === 'gh') return { stdout: JSON.stringify({ state: args[2].endsWith('/1') ? 'MERGED' : 'OPEN' }) };
    return {};
  });
  const cleaned = cleanup({
    stages: [readStage('ABC-1'), readStage('ABC-2')],
    sessions: [sess('ABC-1', 'id1', 'stopped'), sess('ABC-2', 'id2', 'stopped')],
    run,
  });
  assert.deepEqual(cleaned, ['ABC-1']);
  assert.ok(run.calls.some((c) => c.join(' ') === 'claude rm id1'));
  assert.ok(!run.calls.some((c) => c.join(' ') === 'claude rm id2'));
  assert.equal(readStage('ABC-1'), null);
  assert.equal(readStage('ABC-2').stage, 'done');
});

test('selfStopId only for done tickets', () => {
  const input = { session_id: '3ac69543-aaaa-bbbb-cccc-dddddddddddd', cwd: '/r/.claude/worktrees/ABC-1' };
  writeStage('ABC-1', { stage: 'pr-review' });
  assert.equal(selfStopId(input), null);
  writeStage('ABC-1', { stage: 'done' });
  assert.equal(selfStopId(input), '3ac69543');
  assert.equal(selfStopId({ ...input, cwd: '/elsewhere' }), null);
});

test('notify never throws', () => {
  const res = spawnSync('node', ['hooks/notify.mjs'], { input: '', encoding: 'utf8' });
  assert.equal(res.status, 0);
  const res2 = spawnSync('node', ['hooks/on-stop.mjs'], { input: 'garbage', encoding: 'utf8' });
  assert.equal(res2.status, 0);
});

test('cleanup keeps the stage and reports when claude rm refuses', () => {
  writeStage('ABC-1', { stage: 'done', prUrl: 'https://github.com/o/r/pull/1' });
  const logs = [];
  const run = fakeRun((cmd, args) => {
    if (cmd === 'gh') return { stdout: JSON.stringify({ state: 'MERGED' }) };
    if (args[0] === 'rm') return { status: 1, stderr: "push it and run 'claude rm id1' again, or discard the worktree" };
    return {};
  });
  const cleaned = cleanup({ stages: [readStage('ABC-1')], sessions: [sess('ABC-1', 'id1', 'stopped')], run, log: (m) => logs.push(m) });
  assert.deepEqual(cleaned, []);
  assert.equal(readStage('ABC-1').stage, 'done');
  assert.match(logs.join('\n'), /ABC-1: claude rm refused/);
});

test('review: cleanup keeps stages when session listing failed', () => {
  writeStage('ABC-1', { stage: 'done', prUrl: 'https://github.com/o/r/pull/1' });
  const logs = [];
  const run = fakeRun((cmd) => (cmd === 'gh' ? { stdout: JSON.stringify({ state: 'MERGED' }) } : {}));
  assert.deepEqual(cleanup({ stages: [readStage('ABC-1')], sessions: null, run, log: (m) => logs.push(m) }), []);
  assert.equal(readStage('ABC-1').stage, 'done');
  assert.match(logs.join(''), /session list unavailable/);
});
