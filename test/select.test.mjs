import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { selectTickets } from '../lib/select.mjs';
import { main } from '../lib/cli.mjs';
import { writeStage } from '../lib/stage.mjs';
import { useTempHome, tempDir } from './helpers.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const config = { maxParallel: 3, projects: { ABC: { repo: '/r', baseBranch: 'main' } } };
const t = (key, blockedBy = []) => ({ key, blockedBy });
const st = (key, stage, prUrl = null) => ({ key, stage, prUrl, round: 0 });
const reasons = (r) => Object.fromEntries(r.skipped.map((s) => [s.key, s.reason]));

test('launches up to the cap', () => {
  const r = selectTickets({ tickets: ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4', 'ABC-5'].map((k) => t(k)), stages: [], config });
  assert.deepEqual(r.launch, ['ABC-1', 'ABC-2', 'ABC-3']);
  assert.deepEqual(reasons(r), { 'ABC-4': 'parallel limit reached', 'ABC-5': 'parallel limit reached' });
});

test('running tickets count and are not relaunched', () => {
  const stages = [st('ABC-1', 'developing'), st('ABC-2', 'blocked')];
  const r = selectTickets({ tickets: ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4'].map((k) => t(k)), stages, config });
  assert.deepEqual(r.launch, ['ABC-3']);
  assert.deepEqual(reasons(r), { 'ABC-1': 'already running', 'ABC-2': 'already running', 'ABC-4': 'parallel limit reached' });
});

test('tickets with open PRs do not count', () => {
  const stages = ['ABC-7', 'ABC-8', 'ABC-9'].map((k) => st(k, 'pr-review', `https://github.com/o/r/pull/${k}`));
  const r = selectTickets({ tickets: [t('ABC-1')], stages, config });
  assert.deepEqual(r.launch, ['ABC-1']);
});

test('done tickets are never relaunched', () => {
  const r = selectTickets({ tickets: [t('ABC-1'), t('ABC-2')], stages: [st('ABC-1', 'done')], config: { ...config, maxParallel: 1 } });
  assert.deepEqual(r.launch, ['ABC-2']);
  assert.deepEqual(reasons(r), { 'ABC-1': 'already done' });
});

test('blocked by unfinished ticket', () => {
  const r1 = selectTickets({ tickets: [t('ABC-1', [{ key: 'ABC-9', done: false }])], stages: [], config });
  assert.deepEqual(r1.launch, []);
  assert.deepEqual(reasons(r1), { 'ABC-1': 'blocked by ABC-9' });
  const r2 = selectTickets({ tickets: [t('ABC-1', [{ key: 'ABC-9', done: true }])], stages: [], config });
  assert.deepEqual(r2.launch, ['ABC-1']);
});

test('unmapped project does not consume a slot', () => {
  const r = selectTickets({ tickets: [t('XYZ-1'), t('ABC-1')], stages: [], config: { ...config, maxParallel: 1 } });
  assert.deepEqual(r.launch, ['ABC-1']);
  assert.deepEqual(reasons(r), { 'XYZ-1': 'unmapped project' });
});

test('cli select reads tickets on stdin and prints the result', async () => {
  useTempHome();
  const repo = tempDir('wh-repo-');
  const cfgPath = join(tempDir(), 'c.json');
  writeFileSync(cfgPath, JSON.stringify({ maxParallel: 1, projects: { ABC: { repo, testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = cfgPath;
  writeStage('ABC-1', { stage: 'developing' });
  let out = '';
  const code = await main(['select'], {
    stdin: JSON.stringify([t('ABC-1'), t('ABC-2')]),
    stdout: (s) => { out += s; },
    stderr: () => {},
  });
  delete process.env.WORKHORSE_CONFIG;
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { launch: [], skipped: [{ key: 'ABC-1', reason: 'already running' }, { key: 'ABC-2', reason: 'parallel limit reached' }] });
});
