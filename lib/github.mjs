import { COPILOT_LOGINS } from './constants.mjs';

export function parsePrUrl(url) {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(String(url));
  if (!m) throw new Error(`not a GitHub pull request URL: ${url}`);
  return { owner: m[1], repo: m[2], number: Number(m[3]) };
}

function gh(run, args, opts) {
  const res = run('gh', args, opts);
  if (res.status !== 0) throw new Error(`gh ${args[0]} failed: ${(res.stderr || res.stdout).trim()}`);
  return res.stdout;
}

const THREADS_QUERY = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved comments(first:1){nodes{author{login} body path line}}}}}}}';

export function listOpenThreads(prUrl, run) {
  const { owner, repo, number } = parsePrUrl(prUrl);
  const out = gh(run, ['api', 'graphql', '-f', `query=${THREADS_QUERY}`, '-F', `o=${owner}`, '-F', `r=${repo}`, '-F', `n=${number}`]);
  const nodes = JSON.parse(out).data.repository.pullRequest.reviewThreads.nodes;
  return nodes.filter((t) => !t.isResolved).map((t) => {
    const c = t.comments.nodes[0] ?? {};
    const author = c.author?.login ?? 'unknown';
    return { id: t.id, author, isCopilot: COPILOT_LOGINS.includes(author), path: c.path ?? null, line: c.line ?? null, body: c.body ?? '' };
  });
}

export function listReviews(prUrl, run) {
  const { owner, repo, number } = parsePrUrl(prUrl);
  const reviews = JSON.parse(gh(run, ['api', `repos/${owner}/${repo}/pulls/${number}/reviews`, '--paginate']));
  return reviews.map((r) => ({
    id: r.id,
    author: r.user?.login ?? 'unknown',
    isCopilot: COPILOT_LOGINS.includes(r.user?.login),
    state: r.state,
    body: r.body ?? '',
    submittedAt: r.submitted_at ?? null,
  }));
}

export function replyAndResolve(threadId, body, run) {
  gh(run, ['api', 'graphql', '-f', 'query=mutation($t:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$t, body:$b}){comment{id}}}',
    '-f', `t=${threadId}`, '-f', `b=${body}`]);
  gh(run, ['api', 'graphql', '-f', 'query=mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}', '-f', `t=${threadId}`]);
}

// `codex review` prints a trace, then a line `codex`, then the review text.
export function extractCodexReview(stdout) {
  const lines = String(stdout).split('\n');
  const last = lines.lastIndexOf('codex');
  return (last === -1 ? lines : lines.slice(last + 1)).join('\n').trim();
}

// owner/name of the GitHub repo a local clone points at.
export function cloneRepo(cwd, run) {
  return gh(run, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { cwd }).trim();
}

// Throws unless the clone at cwd is the expected GitHub repo.
export function checkClone(cwd, expected, run) {
  const here = cloneRepo(cwd, run);
  if (here.toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`the clone at ${cwd} is ${here}, not ${expected} as the config says`);
  }
}

// The PR must belong to the repo at cwd, so a wrong URL can never pull
// another repo's reviews into a ticket or post a review onto its PR.
// With branch, the PR must also be that branch's, so a mistyped number
// cannot point one ticket at another ticket's PR in the same repo.
export function checkPrRepo(prUrl, cwd, run, branch = null) {
  const { owner, repo } = parsePrUrl(prUrl);
  const here = cloneRepo(cwd, run);
  if (here.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    throw new Error(`${prUrl} is not a pull request of ${here}, the repo in ${cwd}`);
  }
  if (branch) {
    const head = gh(run, ['pr', 'view', prUrl, '--json', 'headRefName', '--jq', '.headRefName'], { cwd }).trim();
    if (head !== branch) throw new Error(`${prUrl} is the pull request of branch ${head}, not ${branch}`);
  }
}

export function codexReview({ base, prUrl, cwd, run, branch = null }) {
  checkPrRepo(prUrl, cwd, run, branch);
  const res = run('codex', ['review', '--base', base], { cwd, input: '', timeout: 900000 });
  if (res.status !== 0) return { output: (res.stderr || res.stdout).trim(), posted: false };
  const output = extractCodexReview(res.stdout);
  const body = `## Codex review\n\n${output || 'No findings.'}`;
  gh(run, ['pr', 'comment', prUrl, '--body-file', '-'], { input: body });
  return { output, posted: true };
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 'green' | 'failed' | 'no-checks'. Checks can take a while to register after
// a push, and `gh pr checks` reports "no checks reported" until they do.
export function waitForChecks(prUrl, {
  run, sleep = sleepMs, now = Date.now, registerTimeoutMs = 300000, pollMs = 15000, watchTimeoutMs = 3600000,
} = {}) {
  const started = now();
  let registered = false;
  for (;;) {
    if (registered && now() - started > watchTimeoutMs) return 'failed';
    const res = run('gh', ['pr', 'checks', prUrl, '--json', 'name,state,bucket']);
    let checks = null;
    try { checks = JSON.parse(res.stdout); } catch { checks = null; }
    if (Array.isArray(checks) && checks.length > 0) {
      registered = true;
      if (checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel')) return 'failed';
      if (!checks.some((c) => c.bucket === 'pending')) return 'green';
    } else if (Array.isArray(checks) || /no checks reported/.test(`${res.stderr}${res.stdout}`)) {
      if (!registered && now() - started >= registerTimeoutMs) return 'no-checks';
    } else {
      throw new Error(`gh pr checks failed: ${(res.stderr || res.stdout).trim()}`);
    }
    sleep(pollMs);
  }
}

// 'reviewed' once Copilot has submitted a review after `since`, else 'timeout'.
export function waitForCopilot(prUrl, {
  run, since, timeoutMs, pollMs = 60000, sleep = sleepMs, now = Date.now,
}) {
  const after = Date.parse(since);
  const started = now();
  for (;;) {
    const fresh = listReviews(prUrl, run).some((r) => r.isCopilot && r.submittedAt && Date.parse(r.submittedAt) > after);
    if (fresh) return 'reviewed';
    if (now() - started >= timeoutMs) return 'timeout';
    sleep(pollMs);
  }
}
