import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readStage, writeStage, listStages, removeStage, countsTowardCap, STAGES,
} from '../lib/stage.mjs';
import { main } from '../lib/cli.mjs';
import { useTempHome } from './helpers.mjs';

let home;
beforeEach(() => { home = useTempHome(); });

const quiet = { stdout: () => {}, stderr: () => {} };

test('writeStage merges and stamps', () => {
  writeStage('ABC-1', { stage: 'queued', lastAction: 'launched' });
  const s = writeStage('ABC-1', { stage: 'developing' });
  assert.equal(s.stage, 'developing');
  assert.equal(s.lastAction, 'launched');
  assert.equal(s.key, 'ABC-1');
  assert.ok(!Number.isNaN(Date.parse(s.updatedAt)));
  assert.match(s.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(readStage('ABC-1'), s);
});

test('new stage has defaults', () => {
  const s = writeStage('ABC-1', { stage: 'queued' });
  assert.equal(s.round, 0);
  assert.equal(s.prUrl, null);
  assert.equal(s.snapshot, null);
  assert.equal(s.lastAction, '');
});

test('rejects unknown stage', () => {
  assert.throws(() => writeStage('ABC-1', { stage: 'nope' }), /unknown stage/);
});

test('STAGES lists the pipeline in order', () => {
  assert.deepEqual(STAGES, ['queued', 'setup', 'security', 'planning', 'developing', 'testing', 'pr-review', 'blocked', 'done']);
});

test('corrupt file is reported not thrown', () => {
  writeStage('ABC-1', { stage: 'testing' });
  writeFileSync(join(home, 'runs', 'ABC-2.json'), '{"key":');
  assert.equal(readStage('ABC-2'), null);
  const { stages, errors } = listStages();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].file, 'ABC-2.json');
  assert.deepEqual(stages.map((s) => s.key), ['ABC-1']);
});

test('removeStage deletes and tolerates missing', () => {
  writeStage('ABC-1', { stage: 'done' });
  removeStage('ABC-1');
  assert.equal(readStage('ABC-1'), null);
  removeStage('ABC-1');
});

test('countsTowardCap', () => {
  assert.equal(countsTowardCap({ stage: 'developing', prUrl: null }), true);
  assert.equal(countsTowardCap({ stage: 'blocked', prUrl: null }), true);
  assert.equal(countsTowardCap({ stage: 'blocked', prUrl: 'https://x' }), false);
  assert.equal(countsTowardCap({ stage: 'done', prUrl: null }), false);
});

test('cli stage sets fields, and only takes a PR of the ticket\'s own repo', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const repo = mkdtempSync(join(tmpdir(), 'wh-repo-'));
  writeFileSync(join(home, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = join(home, 'c.json');
  writeStage('ABC-1', { stage: 'developing', repo: 'app' });
  const run = (cmd, args, opts) => {
    if (opts?.cwd === repo && args[0] === 'repo') return { status: 0, stdout: 'o/r\n', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') return { status: 0, stdout: args[2].endsWith('/2') ? 'ABC-9\n' : 'ABC-1\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.equal(await main(['stage', 'ABC-1', 'testing', '--pr', 'https://github.com/x/other/pull/1'], { ...quiet, run }), 1);
  assert.equal(await main(['stage', 'ABC-1', 'testing', '--pr', 'https://github.com/o/r/pull/2'], { ...quiet, run }), 1, 'another ticket\'s PR in the same repo');
  const code = await main(['stage', 'ABC-1', 'testing', '--action', 'ran suite', '--round', '2', '--pr', 'https://github.com/o/r/pull/1'], { ...quiet, run });
  delete process.env.WORKHORSE_CONFIG;
  assert.equal(code, 0);
  const s = readStage('ABC-1');
  assert.equal(s.stage, 'testing');
  assert.equal(s.lastAction, 'ran suite');
  assert.equal(s.round, 2);
  assert.equal(s.prUrl, 'https://github.com/o/r/pull/1');
});

test('cli unknown subcommand returns 2', async () => {
  assert.equal(await main(['nope'], quiet), 2);
});

test('cli stage --snapshot-file stores the file contents', async () => {
  const { writeFileSync: w } = await import('node:fs');
  const f = join(home, 'snap.md');
  w(f, 'ABC-1 description\nacceptance criteria');
  assert.equal(await main(['stage', 'ABC-1', 'security', '--snapshot-file', f], quiet), 0);
  assert.equal(readStage('ABC-1').snapshot, 'ABC-1 description\nacceptance criteria');
});

test('cli config prints project settings for a ticket', async () => {
  const { writeFileSync: w, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const repo = mkdtempSync(join(tmpdir(), 'wh-repo-'));
  const cfg = join(home, 'c.json');
  w(cfg, JSON.stringify({ maxReviewRounds: 2, projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'npm test' } } }));
  process.env.WORKHORSE_CONFIG = cfg;
  let out = '';
  assert.equal(await main(['config', 'abc-4', '--repo', 'app'], { stdout: (s) => { out += s; }, stderr: () => {} }), 0);
  const c = JSON.parse(out);
  assert.equal(c.key, 'ABC');
  assert.equal(c.testCommand, 'npm test');
  assert.equal(c.maxReviewRounds, 2);
  assert.equal(c.readyLabel, 'agent-ready');
  assert.equal(await main(['config', 'XYZ-1', '--repo', 'app'], quiet), 1);
  delete process.env.WORKHORSE_CONFIG;
});

test('review: structurally wrong records are reported as unreadable', () => {
  writeFileSync(join(home, 'runs', 'ABC-3.json'), JSON.stringify({ key: 'ABC-3', stage: 'pr-review', prUrl: 42, round: 1 }));
  writeFileSync(join(home, 'runs', 'ABC-4.json'), JSON.stringify({ key: 'ABC-4', stage: 'testing', round: 'two' }));
  assert.equal(readStage('ABC-3'), null);
  const { stages, errors } = listStages();
  assert.deepEqual(stages, []);
  assert.deepEqual(errors.map((e) => e.file), ['ABC-3.json', 'ABC-4.json']);
});
