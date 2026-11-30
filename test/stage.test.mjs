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

test('cli stage sets fields', async () => {
  const code = await main(['stage', 'ABC-1', 'testing', '--action', 'ran suite', '--round', '2', '--pr', 'https://gh/pr/1'], quiet);
  assert.equal(code, 0);
  const s = readStage('ABC-1');
  assert.equal(s.stage, 'testing');
  assert.equal(s.lastAction, 'ran suite');
  assert.equal(s.round, 2);
  assert.equal(s.prUrl, 'https://gh/pr/1');
});

test('cli unknown subcommand returns 2', async () => {
  assert.equal(await main(['nope'], quiet), 2);
});
