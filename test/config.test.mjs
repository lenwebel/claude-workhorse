import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, projectFor, repoFromLabels, ticketRef, ticketSettings, ConfigError, defaultGoJql } from '../lib/config.mjs';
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
  const cfg = loadConfig(writeConfig({ projects: { abc: {}, DEF: {} }, repos: { app: { path: repo, description: 'd', projects: ['ABC'] } } }));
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
    key: 'ABC', transitions: { start: 'In Progress', done: 'In Review' }, github: null, repoName: 'app', repo, tracker: 'jira',
    baseBranch: 'dev', setupCommand: null, copyFiles: [], testCommand: 'npm test', runCommand: null,
  });
  assert.equal(ticketSettings(cfg, 'XYZ-1', 'app'), null);
  assert.equal(ticketSettings(cfg, 'ABC-1', 'nope'), null);
  assert.equal(ticketSettings(cfg, 'ABC-1', undefined), null);
});

const withShop = (app, shop, extra = {}) => ({
  projects: { ABC: {} },
  repos: {
    app: { path: app, description: 'The web app.', testCommand: 'npm test' },
    shop: { path: shop, description: 'The shop.', tracker: 'github', github: 'o/shop', testCommand: 'npm test', ...extra },
  },
});

test('a repo can take its tickets from GitHub issues', () => {
  const app = tempDir('wh-repo-');
  const shop = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig(withShop(app, shop)));
  assert.equal(cfg.repos.app.tracker, 'jira');
  assert.equal(cfg.repos.shop.tracker, 'github');
  assert.deepEqual(ticketRef(cfg, 'shop-12'), { tracker: 'github', repoName: 'shop', number: 12 });
  assert.equal(ticketRef(cfg, 'abc-3').tracker, 'jira');
  assert.equal(ticketRef(cfg, 'app-3'), null);
  assert.equal(ticketRef(cfg, 'shop'), null);
  assert.deepEqual(ticketSettings(cfg, 'shop-12'), {
    issue: 12, github: 'o/shop', repoName: 'shop', repo: shop, tracker: 'github',
    baseBranch: 'main', setupCommand: null, copyFiles: [], testCommand: 'npm test', runCommand: null,
  });
  assert.equal(ticketSettings(cfg, 'shop-12', 'app'), null, 'an issue only runs in its own repo');
  assert.equal(ticketSettings(cfg, 'ABC-1', 'shop'), null, 'a Jira ticket never runs in a GitHub-tracked repo');
});

test('GitHub issues alone need no Jira project or goJql', () => {
  const cfg = loadConfig(writeConfig({ repos: withShop(tempDir(), tempDir()).repos }));
  assert.deepEqual(cfg.projects, {});
  assert.equal(cfg.goJql, null);
});

test('rejects an unknown tracker and a GitHub repo named like a Jira project', () => {
  assert.throws(() => loadConfig(writeConfig(withShop(tempDir(), tempDir(), { tracker: 'linear' }))), /repos\.shop\.tracker: must be one of jira, github/);
  const clash = withShop(tempDir(), tempDir());
  clash.projects = { SHOP: {} };
  assert.throws(() => loadConfig(writeConfig(clash)), /cannot share its name with a Jira project/);
});

test('repo names can never read as a ticket key, project key or a second entry for one clone', () => {
  const a = tempDir('wh-repo-');
  const bad = {
    projects: { ABC: {} },
    repos: {
      'shop-2': { path: a, description: 'd', tracker: 'github', github: 'o/s' },
      abc: { path: tempDir('wh-repo-'), description: 'd' },
      twin: { path: a, description: 'd' },
    },
  };
  assert.throws(() => loadConfig(writeConfig(bad)), (err) => {
    assert.match(err.message, /repos\.shop-2: name must not end in -<number>/);
    assert.match(err.message, /repos\.abc: a repo cannot share its name with a Jira project/);
    assert.match(err.message, /repos\.twin\.path: same clone as repos\.shop-2/);
    return true;
  });
});

test('a Jira repo that lists its projects takes tickets from those only', async () => {
  const { selectTickets, refusal } = await import('../lib/select.mjs');
  const repo = tempDir('wh-repo-');
  const cfg = loadConfig(writeConfig({ projects: { ABC: {}, XYZ: {} }, repos: { app: { path: repo, description: 'd', testCommand: 'x', projects: ['abc'] } } }));
  assert.ok(ticketSettings(cfg, 'ABC-1', 'app'));
  assert.equal(ticketSettings(cfg, 'XYZ-1', 'app'), null);
  assert.equal(refusal('XYZ-1', [], cfg, 'app'), 'repo app takes tickets from ABC only');
  const r = selectTickets({ tickets: [{ key: 'XYZ-2', labels: ['repo:app'] }], stages: [], config: cfg });
  assert.deepEqual(r.skipped, [{ key: 'XYZ-2', reason: 'repo app takes tickets from ABC only' }]);
  assert.throws(() => loadConfig(writeConfig({ projects: { ABC: {} }, repos: { app: { path: repo, description: 'd', projects: ['NOPE'] } } })), /every key must be listed under projects/);
});

test('readyJql is limited to the listed projects', () => {
  const cfg = loadConfig(writeConfig(minimal(tempDir('wh-repo-'))));
  assert.match(cfg.readyJql, /^project in \("ABC"\) AND labels = "agent-ready" AND/);
});

test('several Jira projects need each Jira repo to list its projects; GitHub repos need their identity', () => {
  const two = { projects: { ABC: {}, XYZ: {} }, repos: { app: { path: tempDir('wh-repo-'), description: 'd' }, shop: { path: tempDir('wh-repo-'), description: 'd', tracker: 'github' } } };
  assert.throws(() => loadConfig(writeConfig(two)), (err) => {
    assert.match(err.message, /repos\.app\.projects: required when more than one Jira project/);
    assert.match(err.message, /repos\.shop\.github: required/);
    return true;
  });
});
