import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COORDINATOR_AGENT } from './constants.mjs';
import * as stageStore from './stage.mjs';
import { occupiedSlots, refusal } from './select.mjs';

function fnv1a32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function portFor(key) {
  return 4000 + (fnv1a32(key.toUpperCase()) % 1000);
}

export function buildBrief(key, cliPath) {
  return `Work Jira ticket ${key}. Follow your coordinator instructions. The workhorse CLI is ${cliPath}.`;
}

// No per-ticket environment: background sessions share a supervisor whose
// environment leaks between sessions (see docs/spike-findings.md).
export function buildLaunch({ key, project, pluginDir }) {
  return {
    cmd: 'claude',
    args: ['--bg', '-n', key, '-w', key, '--plugin-dir', pluginDir, '--agent', COORDINATOR_AGENT,
      '--permission-mode', 'bypassPermissions', buildBrief(key, join(pluginDir, 'bin', 'workhorse'))],
    cwd: project.repo,
    env: {},
  };
}

export function parseLaunchId(stdout) {
  const m = /backgrounded\s+·\s+([0-9a-f]{6,})\b/.exec(stdout);
  return m ? m[1] : null;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(fn) {
  const lock = join(dirname(stageStore.stageDir()), 'run.lock');
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { mkdirSync(lock); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() > deadline) throw new Error(`could not take ${lock} within 10 s (remove it if no workhorse run is active)`);
      sleepMs(200);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

export function claimTicket({ key, repo, config, store = stageStore }) {
  return withLock(() => {
    const { stages } = store.listStages();
    const reason = refusal(key, stages, config, repo);
    if (reason) return { ok: false, reason };
    if (occupiedSlots(stages) >= config.maxParallel) return { ok: false, reason: 'parallel limit reached' };
    const taken = new Set(stages.filter((x) => x.stage !== 'done' && Number.isInteger(x.port)).map((x) => x.port));
    let port = portFor(key);
    while (taken.has(port)) port = port === 4999 ? 4000 : port + 1;
    store.writeStage(key, { stage: 'queued', lastAction: 'claimed for launch', port, repo });
    return { ok: true };
  });
}

export function runSetup({ key, project, worktree, run, log }) {
  const git = (...args) => {
    const res = run('git', args, { cwd: worktree });
    if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(res.stderr || res.stdout).trim()}`);
    return res;
  };
  const ahead = Number(git('rev-list', '--count', 'HEAD', '--not', '--remotes').stdout.trim() || '0');
  if (ahead === 0) {
    git('fetch', 'origin', project.baseBranch);
    git('reset', '--hard', `origin/${project.baseBranch}`);
    if (git('branch', '--show-current').stdout.trim() !== key) git('branch', '-m', key);
  }

  const copied = [];
  const missing = [];
  for (const file of project.copyFiles) {
    const from = join(project.repo, file);
    if (!existsSync(from)) {
      missing.push(file);
      log(`warning: ${file} not found in ${project.repo}, skipped`);
      continue;
    }
    const to = join(worktree, file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    copied.push(file);
  }

  const port = stageStore.readStage(key)?.port ?? portFor(key);
  let setupStatus = null;
  if (project.setupCommand) {
    setupStatus = run('sh', ['-c', project.setupCommand], { cwd: worktree, env: { ...process.env, PORT: String(port) } }).status;
  }
  return { copied, missing, setupStatus, port };
}

