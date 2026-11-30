import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectTickets, priorityRank } from '../lib/select.mjs';
import { resolveTargets } from '../lib/targets.mjs';
import { listIssues, editLabels, ownerCommentsSince, issuePriority, WORKHORSE_MARKER } from '../lib/issues.mjs';
import { defaultGoJql } from '../lib/config.mjs';
import { main } from '../lib/cli.mjs';
import { readStage } from '../lib/stage.mjs';
import { useTempHome, tempDir } from './helpers.mjs';

const config = {
  maxParallel: 5,
  readyLabel: 'agent-ready',
  goJql: defaultGoJql(['ABC']),
  projects: { ABC: {} },
  repos: {
    app: { tracker: 'jira', path: '/r', testCommand: 'npm test' },
    shop: { tracker: 'github', path: '/s', testCommand: 'npm test' },
    blog: { tracker: 'github', path: '/b', testCommand: null },
  },
};

// Answers `gh repo view` with o/shop, the identity the test config names,
// and leaves those calls out of `calls`.
function fakeRun(handler) {
  const calls = [];
  const fn = (cmd, args, opts = {}) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') return { status: 0, stdout: 'o/shop\n', stderr: '' };
    calls.push({ cmd, args, opts });
    return { status: 0, stdout: '', stderr: '', ...(handler(cmd, args, opts) ?? {}) };
  };
  fn.calls = calls;
  return fn;
}

test('select: a GitHub issue goes to its own repo whatever its labels say', () => {
  const r = selectTickets({ tickets: [{ key: 'shop-4', labels: ['repo:app'] }], stages: [], config });
  assert.deepEqual(r.launch, [{ key: 'shop-4', repo: 'shop' }]);
});

test('select: a Jira ticket labelled for a GitHub-tracked repo is refused', () => {
  const r = selectTickets({ tickets: [{ key: 'ABC-1', labels: ['repo:shop'] }], stages: [], config });
  assert.deepEqual(r.skipped, [{ key: 'ABC-1', reason: 'repo shop takes GitHub issues only' }]);
});

test('select: issues in a repo with no testCommand and issues of unknown repos are skipped', () => {
  const r = selectTickets({ tickets: [{ key: 'blog-1' }, { key: 'nope-1' }], stages: [], config });
  assert.deepEqual(r.skipped, [{ key: 'blog-1', reason: 'repo blog has no testCommand' }, { key: 'nope-1', reason: 'unmapped project' }]);
});

test('select: Jira and GitHub tickets share the slots by priority, keeping order within one', () => {
  const tickets = [
    { key: 'ABC-1', labels: ['repo:app'], priority: 'Medium' },
    { key: 'shop-9', priority: null },
    { key: 'shop-2', priority: 'P1' },
    { key: 'ABC-2', labels: ['repo:app'], priority: 'Highest' },
    { key: 'ABC-3', labels: ['repo:app'], priority: 'Medium' },
  ];
  const r = selectTickets({ tickets, stages: [], config: { ...config, maxParallel: 4 } });
  assert.deepEqual(r.launch.map((l) => l.key), ['ABC-2', 'shop-2', 'ABC-1', 'ABC-3']);
  assert.deepEqual(r.skipped, [{ key: 'shop-9', reason: 'parallel limit reached' }]);
});

test('priorityRank puts Jira names and P labels on one scale', () => {
  assert.equal(priorityRank('High'), priorityRank('P1'));
  assert.equal(priorityRank('lowest'), 4);
  assert.equal(priorityRank(undefined), 5);
  assert.equal(issuePriority(['bug', 'p2', 'P1']), 'P2');
  assert.equal(issuePriority(['bug']), null);
});

test('targets: nothing means goJql and every GitHub-tracked repo', () => {
  assert.deepEqual(resolveTargets(config, []), { jql: config.goJql, github: [{ repo: 'shop', numbers: null }, { repo: 'blog', numbers: null }], onlyRepos: null });
});

test('targets: JQL passes through untouched', () => {
  assert.deepEqual(resolveTargets(config, ['project = ABC AND labels = x']), { jql: 'project = ABC AND labels = x', github: [], onlyRepos: null });
});

test('targets: keys split by tracker', () => {
  assert.deepEqual(resolveTargets(config, ['abc-1,', 'shop-3', 'shop-5', 'ABC-2']), {
    jql: 'key in (ABC-1, ABC-2) ORDER BY priority DESC, created ASC',
    github: [{ repo: 'shop', numbers: [3, 5] }],
    onlyRepos: null,
  });
});

test('targets: a project or repo name narrows the default', () => {
  const where = config.goJql.replace(/ ORDER BY .*$/, '');
  assert.deepEqual(resolveTargets(config, ['shop']), { jql: null, github: [{ repo: 'shop', numbers: null }], onlyRepos: null }, 'a GitHub repo means no Jira at all');
  assert.deepEqual(resolveTargets(config, ['abc']), { jql: `(project = "ABC") AND (${where}) ORDER BY priority DESC, created ASC`, github: [], onlyRepos: null });
  assert.deepEqual(resolveTargets(config, ['app']), { jql: `${where} ORDER BY priority DESC, created ASC`, github: [], onlyRepos: ['app'] },
    'a Jira repo searches the whole default, because ungroomed tickets have no repo: label yet');
  assert.deepEqual(resolveTargets(config, ['shop-3', 'shop']).github, [{ repo: 'shop', numbers: null }]);
});

test('targets: "order by" inside quoted text is not the sort clause', () => {
  const cfg = { ...config, goJql: 'summary ~ "foo order by bar" ORDER BY created DESC' };
  assert.equal(resolveTargets(cfg, ['abc']).jql, '(project = "ABC") AND (summary ~ "foo order by bar") ORDER BY created DESC');
  assert.equal(resolveTargets({ ...config, goJql: 'summary ~ "order by"' }, ['abc']).jql, '(project = "ABC") AND (summary ~ "order by") ORDER BY priority DESC, created ASC');
});

test('refusal: a GitHub issue only launches in its own repo', async () => {
  const { refusal } = await import('../lib/select.mjs');
  assert.equal(refusal('shop-4', [], config, 'blog'), 'shop-4 is an issue of shop, not blog');
  assert.equal(refusal('shop-4', [], config, 'shop'), null);
});

test('targets: an unknown word is an error', () => {
  assert.throws(() => resolveTargets(config, ['nope']), /nope is not a ticket key, Jira project or repo/);
});

const issue = (number, labels, createdAt) => ({ number, title: `t${number}`, url: `https://github.com/o/s/issues/${number}`, state: 'OPEN', createdAt, labels: labels.map((name) => ({ name })) });

test('listIssues: open issues, by priority then age, without ones already in hand', () => {
  const run = fakeRun(() => ({ stdout: JSON.stringify([
    issue(1, [], '2026-01-01'), issue(2, ['P2'], '2026-02-01'), issue(3, ['P1'], '2026-03-01'),
    issue(4, ['P2'], '2026-01-15'), issue(5, ['agent-working', 'P0'], '2026-01-01'),
  ]) }));
  const got = listIssues({ repoName: 'shop', path: '/s', run, assignee: '@me' });
  assert.deepEqual(got.map((t) => t.key), ['shop-3', 'shop-4', 'shop-2', 'shop-1']);
  assert.deepEqual(got[0], { key: 'shop-3', number: 3, title: 't3', url: 'https://github.com/o/s/issues/3', state: 'OPEN', labels: ['P1'], priority: 'P1', createdAt: '2026-03-01' });
  assert.deepEqual(run.calls[0].args.slice(0, 4), ['issue', 'list', '--state', 'open']);
  assert.ok(run.calls[0].args.join(' ').includes('--assignee @me'));
  assert.equal(run.calls[0].opts.cwd, '/s');
});

test('listIssues: given numbers, fetches exactly those', () => {
  const run = fakeRun((_c, args) => ({ stdout: JSON.stringify(issue(Number(args[2]), ['agent-done'], '2026-01-01')) }));
  assert.deepEqual(listIssues({ repoName: 'shop', path: '/s', run, numbers: [7] }).map((t) => t.key), ['shop-7']);
});

test('listIssues with blockers adds blockedBy from GitHub issue dependencies, across pages', () => {
  const run = fakeRun((_c, args) => {
    if (args[0] === 'issue') return { stdout: JSON.stringify(issue(7, [], '2026-01-01')) };
    assert.deepEqual(args, ['api', '--paginate', '--slurp', 'repos/{owner}/{repo}/issues/7/dependencies/blocked_by']);
    return { stdout: JSON.stringify([
      [{ number: 3, state: 'open', html_url: 'https://github.com/o/s/issues/3' }],
      [{ number: 9, state: 'closed', html_url: 'https://github.com/o/other/issues/9' }],
    ]) };
  });
  const [t] = listIssues({ repoName: 'shop', path: '/s', run, numbers: [7], blockers: true });
  assert.deepEqual(t.blockedBy, [{ key: 'shop-3', done: false }, { key: 'https://github.com/o/other/issues/9', done: true }]);
  const r = selectTickets({ tickets: [t], stages: [], config });
  assert.deepEqual(r.skipped, [{ key: 'shop-7', reason: 'blocked by shop-3' }]);
});

test('editLabels creates missing labels before adding and skips removing absent ones', () => {
  const run = fakeRun((_c, args) => (args[0] === 'label' && args[1] === 'list' ? { stdout: JSON.stringify([{ name: 'agent-ready' }]) } : {}));
  editLabels({ number: 4, path: '/s', run, add: ['agent-working'], remove: ['agent-ready', 'agent-done'] });
  const cmds = run.calls.map((c) => c.args.slice(0, 3).join(' '));
  assert.deepEqual(cmds, ['label list --limit', 'label create agent-working', 'issue edit 4']);
  assert.deepEqual(run.calls[2].args, ['issue', 'edit', '4', '--add-label', 'agent-working', '--remove-label', 'agent-ready']);
});

test('ownerCommentsSince keeps only the owner\'s own new comments, not workhorse\'s', () => {
  const run = fakeRun((_c, args) => {
    if (args[1] === 'user') return { stdout: 'me\n' };
    return { stdout: JSON.stringify([[
      { user: { login: 'me' }, created_at: '2026-11-30T00:00:00Z', body: 'old', html_url: 'u0' },
      { user: { login: 'me' }, created_at: '2026-11-30T02:00:00Z', body: `${WORKHORSE_MARKER}\nQuestions`, html_url: 'u1' },
    ], [
      { user: { login: 'someone' }, created_at: '2026-11-30T02:00:00Z', body: 'do it', html_url: 'u2' },
      { user: { login: 'me' }, created_at: '2026-11-30T03:00:00Z', body: 'Blue.', html_url: 'u3' },
      { user: { login: 'me' }, created_at: '2026-11-30T01:00:00Z', body: 'Same second.', html_url: 'u4' },
    ]]) };
  });
  const got = ownerCommentsSince({ number: 4, path: '/s', run, since: '2026-11-30T01:00:00.600Z' });
  assert.deepEqual(got.map((c) => c.url), ['u3', 'u4']);
  assert.deepEqual(got[0], { author: 'me', url: 'u3', body: 'Blue.', createdAt: '2026-11-30T03:00:00Z' });
  assert.ok(run.calls[1].args.includes('repos/{owner}/{repo}/issues/4/comments?since=2026-11-30T01:00:00.600Z'));
});

describeCli();
function describeCli() {
  let out;
  let err;
  const io = () => ({ stdout: (s) => { out += `${s}\n`; }, stderr: (s) => { err += `${s}\n`; }, notify: () => {} });
  beforeEach(() => {
    useTempHome();
    out = '';
    err = '';
    const dir = tempDir('wh-cfg-');
    const shop = tempDir('wh-shop-');
    writeFileSync(join(dir, 'c.json'), JSON.stringify({
      projects: { ABC: {} },
      repos: { shop: { path: shop, description: 'd', tracker: 'github', github: 'o/shop', testCommand: 'npm test' } },
    }));
    process.env.WORKHORSE_CONFIG = join(dir, 'c.json');
  });

  test('cli launch: a GitHub issue needs no --repo', async () => {
    const run = fakeRun(() => ({ stdout: 'backgrounded · abc12345 · shop-4\n' }));
    assert.equal(await main(['launch', 'shop-4'], { ...io(), run }), 0);
    assert.equal(readStage('shop-4').repo, 'shop');
    assert.ok(run.calls[0].args.includes('shop-4'));
    assert.equal(await main(['launch', 'ABC-4'], { ...io(), run }), 2, 'a Jira ticket still needs --repo');
  });

  test('cli issues: --ready asks for the ready label, otherwise your issues', async () => {
    const run = fakeRun(() => ({ stdout: '[]' }));
    assert.equal(await main(['issues', '--ready'], { ...io(), run }), 0);
    assert.ok(run.calls[0].args.join(' ').includes('--label agent-ready'));
    await main(['issues', 'shop'], { ...io(), run });
    assert.ok(run.calls[1].args.join(' ').includes('--assignee @me'));
    assert.equal(await main(['issues', 'ABC'], { ...io(), run }), 1);
  });

  test('cli label refuses Jira tickets', async () => {
    assert.equal(await main(['label', 'ABC-1', '--add', 'x'], { ...io(), run: fakeRun(() => ({})) }), 1);
    assert.match(err, /not a GitHub issue ticket/);
  });

  test('cli targets prints the resolved scope', async () => {
    assert.equal(await main(['targets', 'shop-2'], io()), 0);
    assert.deepEqual(JSON.parse(out), { jql: null, github: [{ repo: 'shop', numbers: [2] }], onlyRepos: null });
  });

  test('cli refuses unknown options and options missing their value', async () => {
    assert.equal(await main(['issues', '--repo', 'shop', '--ready'], io()), 2);
    assert.match(err, /unknown option --repo/);
    assert.equal(await main(['launch', 'shop-1', '--repo'], io()), 2);
    assert.match(err, /--repo needs a value/);
  });

  test('cli issue reads and edits through the checked clone only', async () => {
    const run = fakeRun((_c, args) => (args[1] === 'view' ? { stdout: '{"number":3}' } : {}));
    assert.equal(await main(['issue', 'shop-3'], { ...io(), run }), 0);
    assert.equal(out.trim(), '{"number":3}');
    assert.equal(await main(['issue', 'shop-3', '--body-file', '/tmp/b.md'], { ...io(), run }), 0);
    assert.deepEqual(run.calls.at(-1).args, ['issue', 'edit', '3', '--body-file', '/tmp/b.md']);
    const wrong = (cmd, args) => (args[0] === 'repo' ? { status: 0, stdout: 'x/y\n', stderr: '' } : { status: 0, stdout: '', stderr: '' });
    assert.equal(await main(['issue', 'shop-3', '--body-file', '/tmp/b.md'], { ...io(), run: wrong }), 1);
    assert.equal(await main(['issue', 'ABC-3'], { ...io(), run }), 1);
  });

  test('cli status and questions inside a repo show that repo only, unless --all', async () => {
    const { writeStage } = await import('../lib/stage.mjs');
    const { loadConfig } = await import('../lib/config.mjs');
    const shopPath = loadConfig().repos.shop.path;
    writeStage('shop-1', { stage: 'blocked', repo: 'shop', questions: '1. a?' });
    writeStage('ABC-1', { stage: 'blocked', repo: 'app', questions: '1. b?' });
    const run = () => ({ status: 1, stdout: '', stderr: '' });
    assert.equal(await main(['status'], { ...io(), run, cwd: () => shopPath }), 0);
    assert.match(out, /shop-1/);
    assert.doesNotMatch(out, /ABC-1/);
    assert.match(err, /showing shop only/);
    out = '';
    await main(['status', '--all'], { ...io(), run, cwd: () => shopPath });
    assert.match(out, /ABC-1/);
    out = '';
    await main(['questions', '--json'], { ...io(), run, cwd: () => shopPath });
    assert.deepEqual(JSON.parse(out).map((q) => q.key), ['shop-1']);
    out = '';
    await main(['status'], { ...io(), run, cwd: () => '/' });
    assert.match(out, /ABC-1/, 'outside every repo: all tickets');
  });

  test('cli status can show just the named tickets', async () => {
    const { writeStage } = await import('../lib/stage.mjs');
    writeStage('shop-1', { stage: 'developing' });
    writeStage('ABC-1', { stage: 'developing' });
    const run = () => ({ status: 0, stdout: '[]', stderr: '' });
    assert.equal(await main(['status', 'shop-1'], { ...io(), run }), 0);
    assert.match(out, /shop-1/);
    assert.doesNotMatch(out, /ABC-1/);
  });

  test('cli issues refuses a clone that is not the configured GitHub repo', async () => {
    const run = (cmd, args) => (args[0] === 'repo' ? { status: 0, stdout: 'other/repo\n', stderr: '' } : { status: 0, stdout: '[]', stderr: '' });
    assert.equal(await main(['issues', 'shop'], { ...io(), run }), 1);
    assert.match(err, /is other\/repo, not o\/shop/);
  });
}

test('parseArgs: --ready never swallows the repo after it', async () => {
  const { parseArgs } = await import('../lib/cli.mjs');
  assert.deepEqual(parseArgs(['issues', '--ready', 'shop']), { positional: ['issues', 'shop'], flags: { ready: true } });
  assert.deepEqual(parseArgs(['--action', 'x']).flags, { action: 'x' });
});
