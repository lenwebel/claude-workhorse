import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, projectFor, ConfigError } from '../lib/config.mjs';
import { tempDir } from './helpers.mjs';

function writeConfig(obj) {
  const dir = tempDir();
  const path = join(dir, 'workhorse.config.json');
  writeFileSync(path, JSON.stringify(obj));
  return path;
}

test('applies defaults', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig({ projects: { ABC: { repo, testCommand: 'npm test' } } }));
  assert.equal(cfg.maxParallel, 3);
  assert.equal(cfg.maxReviewRounds, 3);
  assert.equal(cfg.copilotWaitMinutes, 10);
  assert.equal(cfg.readyLabel, 'agent-ready');
  assert.equal(cfg.projects.ABC.baseBranch, 'main');
  assert.deepEqual(cfg.projects.ABC.copyFiles, []);
  assert.equal(cfg.projects.ABC.setupCommand, null);
  assert.equal(cfg.projects.ABC.runCommand, null);
  assert.deepEqual(cfg.projects.ABC.transitions, { start: 'In Progress', done: 'In Review' });
});

test('reports all problems at once', () => {
  const path = writeConfig({ projects: { ABC: { repo: 'relative/path' } } });
  assert.throws(() => loadConfig(path), (err) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /projects\.ABC\.testCommand/);
    assert.match(err.message, /projects\.ABC\.repo/);
    return true;
  });
});

test('rejects repo that does not exist', () => {
  const path = writeConfig({ projects: { ABC: { repo: '/no/such/dir/wh', testCommand: 'x' } } });
  assert.throws(() => loadConfig(path), /projects\.ABC\.repo/);
});

test('rejects missing config file with a clear message', () => {
  assert.throws(() => loadConfig('/no/such/workhorse.config.json'), (err) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /not found/);
    return true;
  });
});

test('projectFor matches case-insensitively', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig({ projects: { ABC: { repo, testCommand: 'npm test' } } }));
  assert.equal(projectFor(cfg, 'abc-12').key, 'ABC');
  assert.equal(projectFor(cfg, 'abc-12').repo, repo);
  assert.equal(projectFor(cfg, 'XYZ-1'), null);
});
