import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from '../lib/cli.mjs';
import { useTempHome, tempDir } from './helpers.mjs';

let home;
beforeEach(() => { home = useTempHome(); });

const git = (cwd, ...a) => {
  const res = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${a.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
};

// An origin with branch dev, and a clone of it left on an older feature
// branch: the shape that misled grooming (it read the clone, not dev).
function setup() {
  const dir = realpathSync(tempDir('wh-tree-'));
  const origin = join(dir, 'origin');
  git(dir, 'init', '-q', '-b', 'dev', origin);
  writeFileSync(join(origin, 'a.txt'), 'old\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'one');
  const clone = join(dir, 'clone');
  git(dir, 'clone', '-q', origin, clone);
  git(clone, 'checkout', '-q', '-b', 'old-feature');
  writeFileSync(join(origin, 'a.txt'), 'new\n');
  git(origin, 'commit', '-q', '-am', 'two');
  const config = join(dir, 'c.json');
  writeFileSync(config, JSON.stringify({ repos: { app: { path: clone, description: 'd', tracker: 'github', github: 'o/app', baseBranch: 'dev', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = config;
  return { origin, clone };
}

function capture() {
  const out = [];
  const err = [];
  return { out, err, deps: { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: () => '/' } };
}

test('tree fetches and checks out origin/<baseBranch>, not whatever the clone has', async () => {
  const { origin, clone } = setup();
  const { out, deps } = capture();
  assert.equal(await main(['tree', 'app'], deps), 0);
  const t = JSON.parse(out.join(''));
  assert.equal(t.repo, 'app');
  assert.equal(t.ref, 'origin/dev');
  assert.equal(t.sha, git(origin, 'rev-parse', 'HEAD'));
  assert.ok(t.path.startsWith(join(home, 'trees')), t.path);
  assert.equal(readFileSync(join(t.path, 'a.txt'), 'utf8'), 'new\n');
  // The clone itself is left alone.
  assert.equal(git(clone, 'branch', '--show-current'), 'old-feature');
  assert.equal(readFileSync(join(clone, 'a.txt'), 'utf8'), 'old\n');
});

test('tree run again moves the same snapshot to the newest origin/<baseBranch>', async () => {
  const { origin } = setup();
  const first = capture();
  await main(['tree', 'app'], first.deps);
  const before = JSON.parse(first.out.join(''));
  writeFileSync(join(origin, 'a.txt'), 'newer\n');
  git(origin, 'commit', '-q', '-am', 'three');
  const second = capture();
  assert.equal(await main(['tree', 'app'], second.deps), 0);
  const after = JSON.parse(second.out.join(''));
  assert.equal(after.path, before.path);
  assert.equal(after.sha, git(origin, 'rev-parse', 'HEAD'));
  assert.equal(readFileSync(join(after.path, 'a.txt'), 'utf8'), 'newer\n');
});

test('tree discards stray edits in the snapshot', async () => {
  setup();
  const first = capture();
  await main(['tree', 'app'], first.deps);
  const { path } = JSON.parse(first.out.join(''));
  writeFileSync(join(path, 'a.txt'), 'scribbled\n');
  writeFileSync(join(path, 'stray.txt'), 'x\n');
  const second = capture();
  assert.equal(await main(['tree', 'app'], second.deps), 0);
  assert.equal(readFileSync(join(path, 'a.txt'), 'utf8'), 'new\n');
  assert.equal(existsSync(join(path, 'stray.txt')), false);
});

test('tree fails, and prints no path, when the fetch fails', async () => {
  const { origin } = setup();
  spawnSync('rm', ['-rf', origin]);
  const { out, err, deps } = capture();
  assert.equal(await main(['tree', 'app'], deps), 1);
  assert.equal(out.length, 0);
  assert.match(err.join('\n'), /fetch/);
});

test('tree refuses a repo that is not in the manifest', async () => {
  setup();
  const { err, deps } = capture();
  assert.equal(await main(['tree', 'nope'], deps), 1);
  assert.match(err.join('\n'), /nope/);
});

test('tree with no repo is a usage error', async () => {
  setup();
  const { deps } = capture();
  assert.equal(await main(['tree'], deps), 2);
});
