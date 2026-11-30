import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../lib/cli.mjs';
import { PLUGIN_ROOT } from '../lib/config.mjs';

function fakeInteractive(status = 0) {
  const calls = [];
  const fn = (cmd, args) => { calls.push([cmd, ...args]); return status; };
  fn.calls = calls;
  return fn;
}
const quiet = { stdout: () => {}, stderr: () => {}, cwd: () => '/' };
{
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wh-go0-'));
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { app: { path: dir, description: 'd' } } }));
  process.env.WORKHORSE_CONFIG = join(dir, 'c.json');
  globalThis.goDefaultConfig = join(dir, 'c.json');
}

test('go starts an interactive claude session with the plugin and /workhorse:go', async () => {
  const interactive = fakeInteractive();
  assert.equal(await main(['go', 'ABC-1', 'ABC-2'], { ...quiet, interactive }), 0);
  assert.deepEqual(interactive.calls, [['claude', '--dangerously-skip-permissions', '--plugin-dir', PLUGIN_ROOT, '/workhorse:go ABC-1 ABC-2']]);
});

test('go passes a JQL query through as one argument string', async () => {
  const interactive = fakeInteractive();
  await main(['go', 'project = ABC AND labels = "needs-work"'], { ...quiet, interactive });
  assert.equal(interactive.calls[0][4], '/workhorse:go project = ABC AND labels = "needs-work"');
});

test('go with no tickets leaves the default query to the skill', async () => {
  const interactive = fakeInteractive();
  assert.equal(await main(['go'], { ...quiet, interactive }), 0);
  assert.deepEqual(interactive.calls, [['claude', '--dangerously-skip-permissions', '--plugin-dir', PLUGIN_ROOT, '/workhorse:go']]);
});

test('go returns claude exit status', async () => {
  assert.equal(await main(['go', 'ABC-1'], { ...quiet, interactive: fakeInteractive(5) }), 5);
});

test('go inside a repo from the manifest works that repo only, unless --all', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wh-go-'));
  const shop = join(dir, 'shop');
  mkdirSync(join(shop, 'src'), { recursive: true });
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { shop: { path: shop, description: 'd', tracker: 'github', github: 'o/shop', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = join(dir, 'c.json');
  const interactive = fakeInteractive();
  await main(['go'], { ...quiet, cwd: () => join(shop, 'src'), interactive });
  assert.equal(interactive.calls[0].at(-1), '/workhorse:go shop');
  await main(['go', '--all'], { ...quiet, cwd: () => shop, interactive });
  assert.equal(interactive.calls[1].at(-1), '/workhorse:go');
  await main(['go'], { ...quiet, cwd: () => dir, interactive });
  assert.equal(interactive.calls[2].at(-1), '/workhorse:go');
  await main(['go', 'ABC-1'], { ...quiet, cwd: () => shop, interactive });
  assert.equal(interactive.calls[3].at(-1), '/workhorse:go ABC-1');
  process.env.WORKHORSE_CONFIG = globalThis.goDefaultConfig;
});

test('go in a linked worktree kept outside the clone still scopes to its repo', async () => {
  const { mkdtempSync, writeFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wh-wt-')));
  const shop = join(dir, 'shop');
  const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  git(dir, 'init', '-q', shop);
  git(shop, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  git(shop, 'worktree', 'add', '-q', join(dir, 'elsewhere'));
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ projects: { ABC: {} }, repos: { shop: { path: shop, description: 'd', tracker: 'github', github: 'o/shop', testCommand: 'x' } } }));
  process.env.WORKHORSE_CONFIG = join(dir, 'c.json');
  const interactive = fakeInteractive();
  await main(['go'], { ...quiet, cwd: () => join(dir, 'elsewhere'), interactive });
  assert.equal(interactive.calls[0].at(-1), '/workhorse:go shop');
  process.env.WORKHORSE_CONFIG = globalThis.goDefaultConfig;
});
