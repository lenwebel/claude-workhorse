import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, projectFor, repoFromLabels, ticketSettings, ConfigError, defaultGoJql } from '../lib/config.mjs';
import { tempDir } from './helpers.mjs';

function writeConfig(obj) {
  const dir = tempDir();
  const path = join(dir, 'workhorse.config.json');
  writeFileSync(path, JSON.stringify(obj));
  return path;
}

const minimal = (path, extra = {}) => ({
  projects: { ABC: {} },
  repos: { app: { path, description: 'The web app.', testCommand: 'npm test', ...extra } },
});

test('applies defaults', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig(minimal(repo)));
  assert.equal(cfg.maxParallel, 3);
  assert.equal(cfg.maxReviewRounds, 3);
  assert.equal(cfg.copilotWaitMinutes, 10);
  assert.equal(cfg.readyLabel, 'agent-ready');
  assert.equal(cfg.goJql, defaultGoJql(['ABC']));
  assert.match(cfg.goJql, /^project in \("ABC"\) AND assignee = currentUser\(\) AND sprint in openSprints\(\) AND statusCategory = "To Do"/);
  assert.match(cfg.goJql, /ORDER BY priority DESC, created ASC$/);
  assert.deepEqual(cfg.projects.ABC.transitions, { start: 'In Progress', done: 'In Review' });
  assert.equal(cfg.repos.app.baseBranch, 'main');
  assert.deepEqual(cfg.repos.app.copyFiles, []);
  assert.equal(cfg.repos.app.setupCommand, null);
  assert.equal(cfg.repos.app.runCommand, null);
});

test('default goJql only reaches the listed projects', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig({ ...minimal(repo), projects: { abc: {}, DEF: {} } }));
  assert.match(cfg.goJql, /^project in \("ABC", "DEF"\) AND /);
});

test('goJql can be overridden and must be text', () => {
  const repo = tempDir('wh-repo-');
  assert.equal(loadConfig(writeConfig({ ...minimal(repo), goJql: 'project = ABC' })).goJql, 'project = ABC');
  assert.throws(() => loadConfig(writeConfig({ ...minimal(repo), goJql: '' })), /goJql: must be a JQL query/);
});

test('a repo may have no testCommand', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig(minimal(repo, { testCommand: null })));
  assert.equal(cfg.repos.app.testCommand, null);
});

test('reports all problems at once', () => {
  const path = writeConfig({ projects: { ABC: {} }, repos: { 'bad name': { path: 'relative/path', testCommand: '' } } });
  assert.throws(() => loadConfig(path), (err) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /repos\.bad name: name may only use/);
    assert.match(err.message, /repos\.bad name\.path: must be an absolute path/);
    assert.match(err.message, /repos\.bad name\.description: required/);
    assert.match(err.message, /repos\.bad name\.testCommand: must be a command or null/);
    return true;
  });
});

test('needs projects and repos', () => {
  assert.throws(() => loadConfig(writeConfig({})), (err) => {
    assert.match(err.message, /projects: at least one/);
    assert.match(err.message, /repos: at least one/);
    return true;
  });
});

test('rejects a repo path that does not exist', () => {
  assert.throws(() => loadConfig(writeConfig(minimal('/no/such/dir/wh'))), /repos\.app\.path: directory does not exist/);
});

test('rejects the old per-project repo shape with a pointer to the manifest', () => {
  const repo = tempDir('wh-repo-');
  const path = writeConfig({ projects: { ABC: { repo, testCommand: 'x' } }, repos: minimal(repo).repos });
  assert.throws(() => loadConfig(path), /projects\.<KEY>\.repo is no longer used/);
});

test('rejects missing config file with a clear message', () => {
  assert.throws(() => loadConfig('/no/such/workhorse.config.json'), (err) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /not found/);
    return true;
  });
});

test('projectFor matches case-insensitively', () => {
  const cfg = loadConfig(writeConfig(minimal(tempDir('wh-repo-'))));
  assert.equal(projectFor(cfg, 'abc-12').key, 'ABC');
  assert.equal(projectFor(cfg, 'XYZ-1'), null);
});

test('repoFromLabels reads exactly one repo label', () => {
  assert.deepEqual(repoFromLabels(['agent-ready', 'repo:app']), { repo: 'app' });
  assert.deepEqual(repoFromLabels(['repo:app', 'repo:app']), { repo: 'app' });
  assert.deepEqual(repoFromLabels(['agent-ready']), { error: 'no repo:<name> label' });
  assert.deepEqual(repoFromLabels(undefined), { error: 'no repo:<name> label' });
  assert.deepEqual(repoFromLabels(['repo:app', 'repo:infra']), { error: 'several repo labels (app, infra): split the ticket' });
});

test('ticketSettings merges the project and the repo', () => {
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig(minimal(repo, { baseBranch: 'dev' })));
  assert.deepEqual(ticketSettings(cfg, 'abc-1', 'app'), {
    key: 'ABC', transitions: { start: 'In Progress', done: 'In Review' }, repoName: 'app', repo,
    baseBranch: 'dev', setupCommand: null, copyFiles: [], testCommand: 'npm test', runCommand: null,
  });
  assert.equal(ticketSettings(cfg, 'XYZ-1', 'app'), null);
  assert.equal(ticketSettings(cfg, 'ABC-1', 'nope'), null);
  assert.equal(ticketSettings(cfg, 'ABC-1', undefined), null);
});
