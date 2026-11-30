import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrUrl, listOpenThreads, listReviews, replyAndResolve, codexReview, extractCodexReview, waitForChecks } from '../lib/github.mjs';

function fakeRun(handler) {
  const calls = [];
  const fn = (cmd, args, opts = {}) => { calls.push({ cmd, args, opts }); return { status: 0, stdout: '', stderr: '', ...(handler(cmd, args, opts, calls.length) ?? {}) }; };
  fn.calls = calls;
  return fn;
}
const URL = 'https://github.com/o/r/pull/7';

test('parsePrUrl happy path and rejects issues', () => {
  assert.deepEqual(parsePrUrl(URL), { owner: 'o', repo: 'r', number: 7 });
  assert.throws(() => parsePrUrl('https://github.com/o/r/issues/3'), /not a GitHub pull request URL/);
});

test('listOpenThreads filters resolved and flags Copilot', () => {
  const nodes = [
    { id: 'T1', isResolved: true, comments: { nodes: [{ author: { login: 'me' }, body: 'old', path: 'a', line: 1 }] } },
    { id: 'T2', isResolved: false, comments: { nodes: [{ author: { login: 'copilot-pull-request-reviewer' }, body: 'bug', path: 'b.ts', line: 4 }] } },
    { id: 'T3', isResolved: false, comments: { nodes: [{ author: { login: 'human' }, body: 'q', path: 'c.ts', line: null }] } },
  ];
  const run = fakeRun(() => ({ stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } }) }));
  const threads = listOpenThreads(URL, run);
  assert.deepEqual(threads, [
    { id: 'T2', author: 'copilot-pull-request-reviewer', isCopilot: true, path: 'b.ts', line: 4, body: 'bug' },
    { id: 'T3', author: 'human', isCopilot: false, path: 'c.ts', line: null, body: 'q' },
  ]);
  const args = run.calls[0].args;
  assert.equal(args[0], 'api');
  assert.ok(args.includes('o=o') && args.includes('r=r') && args.includes('n=7'));
});

test('listReviews flags Copilot review with no threads', () => {
  const run = fakeRun(() => ({ stdout: JSON.stringify([
    { id: 11, user: { login: 'copilot-pull-request-reviewer[bot]' }, state: 'COMMENTED', body: 'overview', submitted_at: '2026-11-30T01:00:00Z' },
  ]) }));
  assert.deepEqual(listReviews(URL, run), [
    { id: 11, author: 'copilot-pull-request-reviewer[bot]', isCopilot: true, state: 'COMMENTED', body: 'overview', submittedAt: '2026-11-30T01:00:00Z' },
  ]);
  assert.deepEqual(run.calls[0].args, ['api', 'repos/o/r/pulls/7/reviews', '--paginate']);
});

test('replyAndResolve throws when resolve fails', () => {
  const run = fakeRun((cmd, args, opts, n) => (n === 2 ? { status: 1, stderr: 'not allowed' } : {}));
  assert.throws(() => replyAndResolve('T2', 'fixed in abc123', run), /not allowed/);
  assert.match(run.calls[0].args.join(' '), /addPullRequestReviewThreadReply/);
  assert.match(run.calls[1].args.join(' '), /resolveReviewThread/);
});

const codexOut = 'OpenAI Codex v0.167.0\n--------\nexec\n/bin/zsh -lc git diff\ncodex\nthinking\ncodex\nFound one bug:\n- div by zero\n';

test('extractCodexReview takes text after the last codex line', () => {
  assert.equal(extractCodexReview(codexOut), 'Found one bug:\n- div by zero');
  assert.equal(extractCodexReview('plain text review'), 'plain text review');
});

const ghRepo = (cmd, args) => (cmd === 'gh' && args[0] === 'repo' ? { stdout: 'o/r\n' } : null);

test('codexReview refuses a PR of another repo before running codex', () => {
  const run = fakeRun((cmd, args) => ghRepo(cmd, args) ?? {});
  assert.throws(() => codexReview({ base: 'main', prUrl: 'https://github.com/x/other/pull/7', cwd: '/wt', run }), /not a pull request of o\/r/);
  assert.equal(run.calls.some((c) => c.cmd === 'codex'), false);
});

test('codexReview closes stdin and times out, then posts', () => {
  const run = fakeRun((cmd, args) => ghRepo(cmd, args) ?? (cmd === 'codex' ? { stdout: codexOut } : {}));
  const r = codexReview({ base: 'main', prUrl: URL, cwd: '/wt', run });
  run.calls.shift();
  const codex = run.calls[0];
  assert.deepEqual(codex.args, ['review', '--base', 'main']);
  assert.equal(codex.opts.input, '');
  assert.equal(codex.opts.timeout, 900000);
  assert.equal(codex.opts.cwd, '/wt');
  const post = run.calls[1];
  assert.deepEqual(post.args, ['pr', 'comment', URL, '--body-file', '-']);
  assert.equal(post.opts.input, '## Codex review\n\nFound one bug:\n- div by zero');
  assert.deepEqual(r, { output: 'Found one bug:\n- div by zero', posted: true });
});

test('codexReview posts no-findings body for empty output', () => {
  const run = fakeRun((cmd, args) => ghRepo(cmd, args) ?? (cmd === 'codex' ? { stdout: 'header\ncodex\n\n' } : {}));
  codexReview({ base: 'main', prUrl: URL, cwd: '/wt', run });
  assert.equal(run.calls[2].opts.input, '## Codex review\n\nNo findings.');
});

test('codexReview does not post on codex failure', () => {
  const run = fakeRun((cmd, args) => ghRepo(cmd, args) ?? { status: 1, stderr: 'not logged in' });
  assert.deepEqual(codexReview({ base: 'main', prUrl: URL, cwd: '/wt', run }), { output: 'not logged in', posted: false });
  assert.equal(run.calls.length, 2);
});

function checksRun(sequence) {
  let i = 0;
  return fakeRun(() => sequence[Math.min(i++, sequence.length - 1)]);
}
const none = { status: 1, stderr: "no checks reported on the 'ABC-1' branch" };
const json = (buckets) => ({ status: 0, stdout: JSON.stringify(buckets.map((b, n) => ({ name: `c${n}`, state: b, bucket: b }))) });

test('waitForChecks tolerates checks not registered yet', () => {
  let sleeps = 0;
  const r = waitForChecks(URL, { run: checksRun([none, none, json(['pending']), json(['pass'])]), sleep: () => { sleeps++; } });
  assert.equal(r, 'green');
  assert.equal(sleeps, 3);
});

test('waitForChecks gives up registering', () => {
  let clock = 0;
  const r = waitForChecks(URL, { run: checksRun([none]), sleep: (ms) => { clock += ms; }, now: () => clock, registerTimeoutMs: 30000, pollMs: 15000 });
  assert.equal(r, 'no-checks');
});

test('waitForChecks reports failure', () => {
  assert.equal(waitForChecks(URL, { run: checksRun([json(['pass', 'fail'])]), sleep: () => {} }), 'failed');
  assert.equal(waitForChecks(URL, { run: checksRun([{ status: 8, stdout: JSON.stringify([{ name: 'a', state: 'CANCELLED', bucket: 'cancel' }]) }]), sleep: () => {} }), 'failed');
});

import { waitForCopilot } from '../lib/github.mjs';

const review = (login, at) => ({ id: at, user: { login }, state: 'COMMENTED', body: 'x', submitted_at: at });

test('waitForCopilot returns reviewed once a Copilot review newer than since exists', () => {
  const seq = [
    [review('copilot-pull-request-reviewer[bot]', '2026-11-30T01:00:00Z')],
    [review('copilot-pull-request-reviewer[bot]', '2026-11-30T01:00:00Z'), review('copilot-pull-request-reviewer[bot]', '2026-11-30T02:05:00Z')],
  ];
  let i = 0;
  const run = fakeRun(() => ({ stdout: JSON.stringify(seq[Math.min(i++, seq.length - 1)]) }));
  let sleeps = 0;
  assert.equal(waitForCopilot(URL, { run, since: '2026-11-30T02:00:00Z', timeoutMs: 600000, sleep: () => { sleeps++; } }), 'reviewed');
  assert.equal(sleeps, 1);
});

test('waitForCopilot ignores human reviews and times out', () => {
  let clock = 0;
  const run = fakeRun(() => ({ stdout: JSON.stringify([review('human', '2026-11-30T03:00:00Z')]) }));
  assert.equal(waitForCopilot(URL, { run, since: '2026-11-30T02:00:00Z', timeoutMs: 120000, pollMs: 60000, sleep: (ms) => { clock += ms; }, now: () => clock }), 'timeout');
});

test('review: waitForChecks surfaces unknown gh errors instead of no-checks', () => {
  const run = checksRun([{ status: 1, stderr: 'HTTP 401: Bad credentials' }]);
  assert.throws(() => waitForChecks(URL, { run, sleep: () => {} }), /Bad credentials/);
});

test('review: waitForChecks enforces the watch deadline even when gh errors after registering', () => {
  let clock = 0;
  const run = checksRun([json(['pending']), { status: 1, stderr: "no checks reported on the 'ABC-1' branch" }]);
  const r = waitForChecks(URL, { run, sleep: (ms) => { clock += ms; }, now: () => clock, pollMs: 60000, watchTimeoutMs: 120000 });
  assert.equal(r, 'failed');
});
