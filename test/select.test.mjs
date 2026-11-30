import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectTickets } from '../lib/select.mjs';
import { main } from '../lib/cli.mjs';
import { writeStage } from '../lib/stage.mjs';
import { useTempHome, tempDir } from './helpers.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const config = {
  maxParallel: 3,
  projects: { ABC: {} },
  repos: { app: { path: '/r', testCommand: 'npm test' }, docs: { path: '/d', testCommand: null } },
};
const t = (key, blockedBy = [], labels = ['agent-ready', 'repo:app']) => ({ key, labels, blockedBy });
const st = (key, stage, prUrl = null) => ({ key, stage, prUrl, round: 0 });
const reasons = (r) => Object.fromEntries(r.skipped.map((s) => [s.key, s.reason]));
const keys = (r) => r.launch.map((l) => l.key);

test('launches up to the cap, each with its repo', () => {
  const r = selectTickets({ tickets: ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4', 'ABC-5'].map((k) => t(k)), stages: [], config });
  assert.deepEqual(r.launch, [{ key: 'ABC-1', repo: 'app' }, { key: 'ABC-2', repo: 'app' }, { key: 'ABC-3', repo: 'app' }]);
  assert.deepEqual(reasons(r), { 'ABC-4': 'parallel limit reached', 'ABC-5': 'parallel limit reached' });
});

test('running tickets count and are not relaunched', () => {
  const stages = [st('ABC-1', 'developing'), st('ABC-2', 'blocked')];
  const r = selectTickets({ tickets: ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4'].map((k) => t(k)), stages, config });
  assert.deepEqual(keys(r), ['ABC-3']);
  assert.deepEqual(reasons(r), { 'ABC-1': 'already running', 'ABC-2': 'already running', 'ABC-4': 'parallel limit reached' });
});

test('tickets with open PRs do not count', () => {
  const stages = ['ABC-7', 'ABC-8', 'ABC-9'].map((k) => st(k, 'pr-review', `https://github.com/o/r/pull/${k}`));
  const r = selectTickets({ tickets: [t('ABC-1')], stages, config });
  assert.deepEqual(keys(r), ['ABC-1']);
});

test('done tickets are never relaunched', () => {
  const r = selectTickets({ tickets: [t('ABC-1'), t('ABC-2')], stages: [st('ABC-1', 'done')], config: { ...config, maxParallel: 1 } });
  assert.deepEqual(keys(r), ['ABC-2']);
  assert.deepEqual(reasons(r), { 'ABC-1': 'already done' });
});

test('blocked by unfinished ticket', () => {
  const r1 = selectTickets({ tickets: [t('ABC-1', [{ key: 'ABC-9', done: false }])], stages: [], config });
  assert.deepEqual(r1.launch, []);
  assert.deepEqual(reasons(r1), { 'ABC-1': 'blocked by ABC-9' });
  const r2 = selectTickets({ tickets: [t('ABC-1', [{ key: 'ABC-9', done: true }])], stages: [], config });
  assert.deepEqual(keys(r2), ['ABC-1']);
});

test('unmapped project does not consume a slot', () => {
  const r = selectTickets({ tickets: [t('XYZ-1'), t('ABC-1')], stages: [], config: { ...config, maxParallel: 1 } });
  assert.deepEqual(keys(r), ['ABC-1']);
  assert.deepEqual(reasons(r), { 'XYZ-1': 'unmapped project' });
});

test('repo problems skip the ticket without consuming a slot', () => {
  const tickets = [
    t('ABC-1', [], ['agent-ready']),
    t('ABC-2', [], ['repo:app', 'repo:docs']),
    t('ABC-3', [], ['repo:nope']),
    t('ABC-4', [], ['repo:docs']),
    t('ABC-5'),
  ];
  const r = selectTickets({ tickets, stages: [], config: { ...config, maxParallel: 1 } });
  assert.deepEqual(r.launch, [{ key: 'ABC-5', repo: 'app' }]);
  assert.deepEqual(reasons(r), {
    'ABC-1': 'no repo:<name> label',
    'ABC-2': 'several repo labels (app, docs): split the ticket',
    'ABC-3': 'unknown repo nope (not in the repos manifest)',
    'ABC-4': 'repo docs has no testCommand',
  });
});

test('a running ticket reports running even without a repo label', () => {
  const r = selectTickets({ tickets: [t('ABC-1', [], [])], stages: [st('ABC-1', 'developing')], config });
  assert.deepEqual(reasons(r), { 'ABC-1': 'already running' });
});

test('cli select reads tickets on stdin and prints the result', async () => {
  useTempHome();
  const repo = tempDir('wh-repo-');
  const cfgPath = join(tempDir(), 'c.json');
  writeFileSync(cfgPath, JSON.stringify({ maxParallel: 2, projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = cfgPath;
  writeStage('ABC-1', { stage: 'developing' });
  let out = '';
  const code = await main(['select'], {
    stdin: JSON.stringify([t('ABC-1'), t('ABC-2'), t('ABC-3')]),
    stdout: (s) => { out += s; },
    stderr: () => {},
  });
  delete process.env.WORKHORSE_CONFIG;
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), {
    launch: [{ key: 'ABC-2', repo: 'app' }],
    skipped: [{ key: 'ABC-1', reason: 'already running' }, { key: 'ABC-3', reason: 'parallel limit reached' }],
  });
});
