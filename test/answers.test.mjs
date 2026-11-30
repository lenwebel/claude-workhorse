import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAnswer, takeAnswer, waitForAnswer } from '../lib/answers.mjs';
import { main } from '../lib/cli.mjs';
import { readStage, writeStage } from '../lib/stage.mjs';
import { useTempHome, tempDir } from './helpers.mjs';

let out;
let err;
let notified;
const io = (extra = {}) => ({
  stdout: (s) => { out += `${s}\n`; }, stderr: (s) => { err += `${s}\n`; }, notify: (c) => { notified.push(c); }, ...extra,
});
let home;
beforeEach(() => {
  home = useTempHome();
  out = '';
  err = '';
  notified = [];
});

function clock() {
  let t = 0;
  return { now: () => t, sleep: (ms) => { t += ms; } };
}

test('answers sent at the same moment are all kept', () => {
  for (let i = 0; i < 20; i++) writeAnswer('ABC-9', `a${i}`);
  assert.equal(takeAnswer('ABC-9').split('\n\n').length, 20);
});

test('answers are read once, and two answers before a read are kept together', () => {
  writeAnswer('ABC-1', 'Blue.');
  writeAnswer('ABC-1', 'And the home page.\n');
  assert.equal(takeAnswer('ABC-1'), 'Blue.\n\nAnd the home page.');
  assert.equal(takeAnswer('ABC-1'), null);
});

test('waitForAnswer returns a queued answer', () => {
  const c = clock();
  let polls = 0;
  const sleep = (ms) => { polls++; if (polls === 3) writeAnswer('ABC-1', 'Blue.'); c.sleep(ms); };
  assert.deepEqual(waitForAnswer({ key: 'ABC-1', since: 'x', run: () => ({}), timeoutMs: 60000, sleep, now: c.now }), { via: 'workhorse answer', text: 'Blue.' });
});

test('waitForAnswer times out', () => {
  const c = clock();
  assert.deepEqual(waitForAnswer({ key: 'ABC-1', since: 'x', run: () => ({}), timeoutMs: 20000, ...c }), { via: 'timeout' });
});

test('waitForAnswer picks up the owner\'s reply on a GitHub issue, polling GitHub less often', () => {
  const c = clock();
  let ghCalls = 0;
  const run = (_cmd, args) => {
    if (args[1] === 'user') return { status: 0, stdout: 'me' };
    ghCalls++;
    const comments = ghCalls < 2 ? [[]] : [[{ user: { login: 'me' }, created_at: '2026-11-30T03:00:00Z', body: 'Blue.', html_url: 'https://github.com/o/s/issues/4#c' }]];
    return { status: 0, stdout: JSON.stringify(comments) };
  };
  const r = waitForAnswer({ key: 'shop-4', issue: { number: 4, path: '/s' }, since: '2026-11-30T01:00:00Z', run, timeoutMs: 600000, ...c });
  assert.deepEqual(r, { via: 'github', author: 'me', url: 'https://github.com/o/s/issues/4#c', text: 'Blue.' });
  assert.equal(c.now(), 60000, 'second GitHub poll after a minute');
});

test('cli stage blocked records questions, stamps the time and notifies', async () => {
  const f = join(home, 'q.md');
  writeFileSync(f, '1. Red or blue?\n2. Which page?\n');
  assert.equal(await main(['stage', 'ABC-1', 'blocked', '--action', 'needs a decision', '--questions-file', f], io()), 0);
  const s = readStage('ABC-1');
  assert.equal(s.questions, '1. Red or blue?\n2. Which page?');
  assert.ok(s.blockedAt);
  assert.equal(notified.length, 1);
  assert.equal(await main(['stage', 'ABC-1', 'developing'], io()), 0);
  assert.equal(readStage('ABC-1').questions, null, 'moving on clears the questions');
  assert.equal(await main(['stage', 'ABC-1', 'testing', '--questions-file', f], io()), 2);
});

test('cli questions lists every blocked ticket with its questions', async () => {
  writeStage('ABC-1', { stage: 'blocked', lastAction: 'needs a decision', questions: '1. Red or blue?' });
  writeStage('ABC-2', { stage: 'developing' });
  assert.equal(await main(['questions'], io()), 0);
  assert.match(out, /^ABC-1 {2}blocked .*: needs a decision\n {2}1\. Red or blue\?\n {2}answer: workhorse answer ABC-1/);
  assert.doesNotMatch(out, /ABC-2/);
  out = '';
  await main(['questions', '--json'], io());
  assert.deepEqual(JSON.parse(out).map((q) => q.key), ['ABC-1']);
});

test('cli answer queues text for a blocked ticket only', async () => {
  writeStage('ABC-1', { stage: 'blocked', questions: '1. Red or blue?' });
  assert.equal(await main(['answer', 'ABC-1', 'Blue,', 'please'], io()), 0);
  assert.equal(takeAnswer('ABC-1'), 'Blue, please');
  writeStage('ABC-2', { stage: 'developing' });
  assert.equal(await main(['answer', 'ABC-2', 'x'], io()), 1);
  assert.match(err, /ABC-2 is not waiting for an answer \(stage developing\)/);
});

test('cli answer with no text shows the questions and reads stdin', async () => {
  writeStage('ABC-1', { stage: 'blocked', lastAction: 'needs a decision', questions: '1. Red or blue?' });
  assert.equal(await main(['answer', 'ABC-1'], io({ stdin: 'Blue.\n' })), 0);
  assert.match(out, /1\. Red or blue\?/);
  assert.equal(takeAnswer('ABC-1'), 'Blue.');
  assert.equal(await main(['answer', 'ABC-1'], io({ stdin: '  \n' })), 1);
});

test('cli wait-answer prints the answer', async () => {
  const dir = tempDir('wh-cfg-');
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { app: { path: dir, description: 'd', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = join(dir, 'c.json');
  writeStage('ABC-1', { stage: 'blocked', repo: 'app' });
  writeAnswer('ABC-1', 'Blue.');
  assert.equal(await main(['wait-answer', 'ABC-1'], io()), 0);
  assert.equal(out, 'answered by the owner with workhorse answer:\n\nBlue.\n');
  out = '';
  assert.equal(await main(['wait-answer', 'ABC-1', '--minutes', '0'], io({ answerOptions: clock() })), 0);
  assert.equal(out, 'timeout\n');
  delete process.env.WORKHORSE_CONFIG;
});

test('asking new questions while blocked restamps the time, so old replies are not reread', async () => {
  const first = writeStage('ABC-1', { stage: 'blocked', questions: '1. a?' }).blockedAt;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(writeStage('ABC-1', { stage: 'blocked', lastAction: 'still' }).blockedAt, first);
  assert.notEqual(writeStage('ABC-1', { stage: 'blocked', questions: '1. b?' }).blockedAt, first);
});

test('a queued answer is dropped when the ticket moves on or new questions are asked', async () => {
  const f = join(home, 'q.md');
  writeFileSync(f, '1. a?');
  writeStage('ABC-1', { stage: 'blocked', questions: '1. old?' });
  writeAnswer('ABC-1', 'stale');
  assert.equal(await main(['stage', 'ABC-1', 'developing'], io()), 0);
  assert.equal(takeAnswer('ABC-1'), null);
  writeStage('ABC-1', { stage: 'blocked', questions: '1. old?' });
  writeAnswer('ABC-1', 'stale');
  assert.equal(await main(['stage', 'ABC-1', 'blocked', '--questions-file', f], io()), 0);
  assert.equal(takeAnswer('ABC-1'), null);
  writeAnswer('ABC-1', 'fresh');
  assert.equal(await main(['stage', 'ABC-1', 'blocked', '--action', 'still waiting'], io()), 0);
  assert.equal(takeAnswer('ABC-1'), 'fresh', 'a plain blocked update keeps the answer');
  writeAnswer('ABC-1', 'kept');
  assert.equal(await main(['stage', 'ABC-1', 'devloping'], io()), 2);
  assert.equal(takeAnswer('ABC-1'), 'kept', 'a mistyped stage does not eat the answer');
});
