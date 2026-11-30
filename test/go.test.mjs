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
const quiet = { stdout: () => {}, stderr: () => {} };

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
