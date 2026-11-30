import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { portFor, buildBrief, buildLaunch, claimTicket, runSetup, parseLaunchId } from '../lib/launch.mjs';
import { main } from '../lib/cli.mjs';
import { readStage, writeStage } from '../lib/stage.mjs';
import * as stage from '../lib/stage.mjs';
import { useTempHome, tempDir } from './helpers.mjs';

beforeEach(() => { useTempHome(); });

function fakeRun(responses = {}) {
  const calls = [];
  const fn = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts });
    const key = `${cmd} ${args.join(' ')}`;
    for (const [prefix, res] of Object.entries(responses)) {
      if (key.startsWith(prefix)) return { status: 0, stdout: '', stderr: '', ...res };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  fn.calls = calls;
  return fn;
}

const project = (repo, extra = {}) => ({
  key: 'ABC', repo, baseBranch: 'main', setupCommand: 'npm ci', copyFiles: ['.env'],
  testCommand: 'npm test', runCommand: null, transitions: { start: 'In Progress', done: 'In Review' }, ...extra,
});

test('portFor is stable and in range', () => {
  assert.equal(portFor('ABC-1'), portFor('ABC-1'));
  assert.equal(portFor('abc-1'), portFor('ABC-1'));
  for (let i = 0; i < 200; i++) {
    const p = portFor(`KEY-${i}`);
    assert.ok(p >= 4000 && p <= 4999, `port ${p}`);
  }
});

test('buildBrief names the ticket and the CLI path', () => {
  assert.equal(buildBrief('ABC-1', '/p/bin/workhorse'),
    'Work ticket ABC-1. Follow your coordinator instructions. The workhorse CLI is /p/bin/workhorse.');
});

test('buildLaunch args', () => {
  const l = buildLaunch({ key: 'ABC-1', project: project('/repo'), pluginDir: '/plugin' });
  assert.equal(l.cmd, 'claude');
  assert.deepEqual(l.args, ['--bg', '-n', 'ABC-1', '-w', 'ABC-1', '--plugin-dir', '/plugin', '--agent', 'workhorse:coordinator',
    '--dangerously-skip-permissions', buildBrief('ABC-1', '/plugin/bin/workhorse')]);
  assert.equal(l.cwd, '/repo');
});

test('parseLaunchId reads the short id', () => {
  assert.equal(parseLaunchId('backgrounded · c4f79fd0 · SPK-1\n  claude agents  list sessions'), 'c4f79fd0');
  assert.equal(parseLaunchId('something else'), null);
});

test('runSetup copies files and runs setup with PORT', () => {
  const repo = tempDir('wh-repo-');
  const wt = tempDir('wh-wt-');
  writeFileSync(join(repo, '.env'), 'A=1');
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' }, 'git branch --show-current': { stdout: 'worktree-ABC-1\n' } });
  const res = runSetup({ key: 'ABC-1', project: project(repo), worktree: wt, run, log: () => {} });
  assert.equal(readFileSync(join(wt, '.env'), 'utf8'), 'A=1');
  assert.deepEqual(res.copied, ['.env']);
  const setup = run.calls.find((c) => c.cmd === 'sh');
  assert.deepEqual(setup.args, ['-c', 'npm ci']);
  assert.equal(setup.opts.cwd, wt);
  assert.equal(setup.opts.env.PORT, String(portFor('ABC-1')));
  assert.equal(res.setupStatus, 0);
  assert.equal(res.port, portFor('ABC-1'));
});

test('missing copy file warns and continues', () => {
  const repo = tempDir('wh-repo-');
  const wt = tempDir('wh-wt-');
  writeFileSync(join(repo, '.env'), 'A=1');
  const logs = [];
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' } });
  const res = runSetup({ key: 'ABC-1', project: project(repo, { copyFiles: ['.env', '.env.local'] }), worktree: wt, run, log: (m) => logs.push(m) });
  assert.deepEqual(res.missing, ['.env.local']);
  assert.ok(logs.some((l) => l === `warning: .env.local not found in ${repo}, skipped`));
  assert.ok(run.calls.some((c) => c.cmd === 'sh'));
});

test('copyFiles creates parent directories', () => {
  const repo = tempDir('wh-repo-');
  const wt = tempDir('wh-wt-');
  mkdirSync(join(repo, 'config'));
  writeFileSync(join(repo, 'config', 'local.json'), '{}');
  runSetup({ key: 'ABC-1', project: project(repo, { copyFiles: ['config/local.json'], setupCommand: null }), worktree: wt, run: fakeRun({ 'git rev-list': { stdout: '0\n' } }), log: () => {} });
  assert.ok(existsSync(join(wt, 'config', 'local.json')));
});

test('runSetup renames branch and resets to base', () => {
  const wt = tempDir('wh-wt-');
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' }, 'git branch --show-current': { stdout: 'worktree-ABC-1\n' } });
  runSetup({ key: 'ABC-1', project: project(tempDir(), { copyFiles: [], setupCommand: null }), worktree: wt, run, log: () => {} });
  const git = run.calls.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
  assert.ok(git.includes('fetch origin main'));
  assert.ok(git.includes('reset --hard origin/main'));
  assert.ok(git.includes('branch -m ABC-1'));
});

test('runSetup leaves a resumed branch alone', () => {
  const wt = tempDir('wh-wt-');
  const run = fakeRun({ 'git rev-list': { stdout: '3\n' }, 'git branch --show-current': { stdout: 'ABC-1\n' } });
  runSetup({ key: 'ABC-1', project: project(tempDir(), { copyFiles: [], setupCommand: null }), worktree: wt, run, log: () => {} });
  const git = run.calls.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
  assert.ok(!git.some((g) => g.startsWith('reset')));
  assert.ok(!git.some((g) => g.startsWith('branch -m')));
});

test('runSetup reports setup failure status', () => {
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' }, sh: { status: 7 } });
  const res = runSetup({ key: 'ABC-1', project: project(tempDir(), { copyFiles: [] }), worktree: tempDir(), run, log: () => {} });
  assert.equal(res.setupStatus, 7);
});

const config = { maxParallel: 3, projects: { ABC: {} }, repos: { app: { path: '/r', testCommand: 'npm test' } } };

test('claimTicket refuses a second claim', () => {
  assert.deepEqual(claimTicket({ key: 'ABC-1', repo: 'app', config }), { ok: true });
  assert.equal(readStage('ABC-1').stage, 'queued');
  assert.equal(readStage('ABC-1').repo, 'app');
  assert.deepEqual(claimTicket({ key: 'ABC-1', repo: 'app', config }), { ok: false, reason: 'already running' });
  const one = { ...config, maxParallel: 1 };
  assert.deepEqual(claimTicket({ key: 'ABC-2', repo: 'app', config: one }), { ok: false, reason: 'parallel limit reached' });
});

test('claimTicket refuses done and unmapped tickets', () => {
  writeStage('ABC-5', { stage: 'done' });
  assert.deepEqual(claimTicket({ key: 'ABC-5', repo: 'app', config }), { ok: false, reason: 'already done' });
  assert.deepEqual(claimTicket({ key: 'XYZ-1', repo: 'app', config }), { ok: false, reason: 'unmapped project' });
  assert.deepEqual(claimTicket({ key: 'ABC-6', repo: 'nope', config }), { ok: false, reason: 'unknown repo nope (not in the repos manifest)' });
  assert.equal(readStage('ABC-6'), null);
});

test('claimTicket releases the lock on error', () => {
  let n = 0;
  const failing = { ...stage, writeStage: (...a) => { if (n++ === 0) throw new Error('disk full'); return stage.writeStage(...a); } };
  assert.throws(() => claimTicket({ key: 'ABC-1', repo: 'app', config, store: failing }), /disk full/);
  assert.deepEqual(claimTicket({ key: 'ABC-1', repo: 'app', config, store: failing }), { ok: true });
});

function cliEnv() {
  const repo = tempDir('wh-repo-');
  const cfg = join(tempDir(), 'c.json');
  writeFileSync(cfg, JSON.stringify({ projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'x', baseBranch: 'dev' } } }));
  process.env.WORKHORSE_CONFIG = cfg;
  return repo;
}

test('cli launch cleans up on claude failure', async () => {
  const repo = cliEnv();
  const run = fakeRun({ claude: { status: 1, stderr: 'Workspace not trusted.' } });
  const errs = [];
  const code = await main(['launch', 'ABC-1', '--repo', 'app'], { run, stdout: () => {}, stderr: (s) => errs.push(s) });
  assert.equal(code, 1);
  assert.equal(readStage('ABC-1'), null);
  assert.ok(errs.join('\n').includes('Workspace not trusted.'));
  const ok = fakeRun({ claude: { stdout: 'backgrounded · abcd1234 · ABC-1\n' } });
  assert.equal(await main(['launch', 'ABC-1', '--repo', 'app'], { run: ok, stdout: () => {}, stderr: () => {} }), 0);
  assert.equal(readStage('ABC-1').sessionId, 'abcd1234');
  assert.equal(readStage('ABC-1').repo, 'app');
  assert.equal(ok.calls.find((c) => c.cmd === 'claude').opts.cwd, repo);
  delete process.env.WORKHORSE_CONFIG;
});

test('cli launch refuses with exit 3', async () => {
  cliEnv();
  writeStage('ABC-1', { stage: 'developing' });
  const errs = [];
  const code = await main(['launch', 'ABC-1', '--repo', 'app'], { run: fakeRun(), stdout: () => {}, stderr: (s) => errs.push(s) });
  assert.equal(code, 3);
  assert.match(errs.join(''), /already running/);
  delete process.env.WORKHORSE_CONFIG;
});

test('review: runSetup stops when a git step fails', () => {
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' }, 'git fetch': { status: 128, stderr: 'fatal: no such remote' } });
  assert.throws(() => runSetup({ key: 'ABC-1', project: project(tempDir(), { copyFiles: [] }), worktree: tempDir(), run, log: () => {} }), /git fetch origin main failed: fatal: no such remote/);
  assert.ok(!run.calls.some((c) => c.cmd === 'sh'));
});

test('review: claimTicket gives concurrent tickets distinct ports', () => {
  const ports = new Set();
  // ABC-29 and ABC-32 hash to the same port.
  assert.equal(portFor('ABC-29'), portFor('ABC-32'));
  for (const key of ['ABC-29', 'ABC-32']) {
    assert.deepEqual(claimTicket({ key, repo: 'app', config }), { ok: true });
    ports.add(readStage(key).port);
  }
  assert.equal(ports.size, 2);
  assert.equal(readStage('ABC-29').port, portFor('ABC-29'));
});

test('review: runSetup uses the claimed port', () => {
  writeStage('ABC-1', { stage: 'queued', port: 4321 });
  const run = fakeRun({ 'git rev-list': { stdout: '0\n' } });
  const res = runSetup({ key: 'ABC-1', project: project(tempDir(), { copyFiles: [] }), worktree: tempDir(), run, log: () => {} });
  assert.equal(res.port, 4321);
  assert.equal(run.calls.find((c) => c.cmd === 'sh').opts.env.PORT, '4321');
});

test('cli launch needs --repo', async () => {
  cliEnv();
  const errs = [];
  assert.equal(await main(['launch', 'ABC-1'], { run: fakeRun(), stdout: () => {}, stderr: (x) => errs.push(x) }), 2);
  assert.match(errs.join(''), /--repo <name>/);
  delete process.env.WORKHORSE_CONFIG;
});

test('cli config KEY uses the repo recorded at launch, or --repo', async () => {
  const repo = cliEnv();
  const out = [];
  const errs = [];
  const deps = { stdout: (x) => out.push(x), stderr: (x) => errs.push(x) };
  assert.equal(await main(['config', 'ABC-1'], deps), 1);
  assert.match(errs.join(''), /no repo recorded/);
  assert.equal(await main(['config', 'ABC-1', '--repo', 'app'], deps), 0);
  assert.equal(JSON.parse(out.pop()).baseBranch, 'dev');
  writeStage('ABC-1', { stage: 'developing', repo: 'app' });
  assert.equal(await main(['config', 'ABC-1'], deps), 0);
  const s = JSON.parse(out.pop());
  assert.equal(s.repo, repo);
  assert.equal(s.repoName, 'app');
  assert.equal(s.maxReviewRounds, 3);
  assert.equal(s.repos, undefined);
  assert.equal(await main(['config', 'ABC-1', '--repo', 'nope'], deps), 1);
  assert.match(errs.join(''), /unknown repo nope/);
  delete process.env.WORKHORSE_CONFIG;
});

test('cli repos prints the manifest for grooming', async () => {
  const repo = cliEnv();
  let out = '';
  assert.equal(await main(['repos'], { stdout: (x) => { out += x; }, stderr: () => {} }), 0);
  assert.deepEqual(JSON.parse(out), [{ name: 'app', tracker: 'jira', projects: null, github: null, description: 'd', path: repo, baseBranch: 'dev', testCommand: 'x' }]);
  delete process.env.WORKHORSE_CONFIG;
});
