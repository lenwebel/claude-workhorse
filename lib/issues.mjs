// GitHub issues as workhorse tickets, for repos with "tracker": "github".
// Every gh call runs in the repo's local clone, so gh resolves which GitHub
// repo is meant from the clone's remote and the config never names it.
import { priorityRank } from './select.mjs';

// Marks comments workhorse posts with the owner's gh login, so they are never
// read back as the owner's answer.
export const WORKHORSE_MARKER = '<!-- workhorse -->';
const IN_HAND = ['agent-working', 'agent-done'];

// gh api --paginate prints one JSON array per page; --slurp wraps them in an
// outer array.
function ghPages(run, path, opts) {
  return JSON.parse(gh(run, ['api', '--paginate', '--slurp', path], opts)).flat();
}

function gh(run, args, opts = {}) {
  const res = run('gh', args, opts);
  if (res.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(res.stderr || res.stdout).trim()}`);
  return res.stdout;
}

// The first P0 to P4 label, as the priority select ranks on.
export function issuePriority(labels) {
  const p = labels.find((l) => /^p[0-4]$/i.test(l));
  return p ? p.toUpperCase() : null;
}

const FIELDS = 'number,title,labels,url,createdAt,state';

function toTicket(repoName, issue) {
  const labels = (issue.labels ?? []).map((l) => l.name);
  return {
    key: `${repoName}-${issue.number}`, number: issue.number, title: issue.title, url: issue.url,
    state: issue.state, labels, priority: issuePriority(labels), createdAt: issue.createdAt,
  };
}

// The issues blocking this one (GitHub issue dependencies), as select's
// blockedBy: { key, done }. A blocker in this repo gets its ticket key; one
// elsewhere is named by its URL.
function blockersOf(ticket, repoName, path, run) {
  const prefix = ticket.url.replace(/\d+$/, '');
  return ghPages(run, `repos/{owner}/{repo}/issues/${ticket.number}/dependencies/blocked_by`, { cwd: path }).map((b) => ({
    key: String(b.html_url).startsWith(prefix) ? `${repoName}-${b.number}` : b.html_url,
    done: b.state === 'closed',
  }));
}

// Issues of one repo in workhorse order (priority, then oldest first). With
// numbers: exactly those issues. Otherwise open issues, optionally only those
// assigned to `assignee` or carrying `label`, leaving out issues a
// coordinator already owns or has finished. With blockers, each ticket also
// gets blockedBy, so select holds back issues whose dependencies are open.
export function listIssues({ repoName, path, run, numbers = null, assignee = null, label = null, blockers = false }) {
  let tickets;
  if (numbers) {
    tickets = numbers.map((n) => toTicket(repoName, JSON.parse(gh(run, ['issue', 'view', String(n), '--json', FIELDS], { cwd: path }))));
  } else {
    const args = ['issue', 'list', '--state', 'open', '--limit', '10000', '--json', FIELDS];
    if (assignee) args.push('--assignee', assignee);
    if (label) args.push('--label', label);
    tickets = JSON.parse(gh(run, args, { cwd: path })).map((i) => toTicket(repoName, i))
      .filter((t) => !t.labels.some((l) => IN_HAND.includes(l)));
  }
  if (blockers) for (const t of tickets) t.blockedBy = blockersOf(t, repoName, path, run);
  return tickets.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority)
    || String(a.createdAt).localeCompare(String(b.createdAt)));
}

// Add and remove issue labels, creating any added label the repo lacks
// (gh refuses labels that do not exist) and skipping removals of labels the
// repo does not have.
export function editLabels({ number, path, run, add = [], remove = [] }) {
  const existing = new Set(JSON.parse(gh(run, ['label', 'list', '--limit', '1000', '--json', 'name'], { cwd: path })).map((l) => l.name));
  for (const name of add.filter((l) => !existing.has(l))) {
    // --force: another coordinator may create the same label first.
    gh(run, ['label', 'create', name, '--color', 'ededed', '--description', 'workhorse', '--force'], { cwd: path });
  }
  const args = ['issue', 'edit', String(number)];
  if (add.length) args.push('--add-label', add.join(','));
  const removable = remove.filter((l) => existing.has(l));
  if (removable.length) args.push('--remove-label', removable.join(','));
  if (args.length > 3) gh(run, args, { cwd: path });
}

// Comments the owner (the gh login) wrote on the issue after `since`, other
// than the ones workhorse posted for them.
export function ownerCommentsSince({ number, path, run, since }) {
  const me = gh(run, ['api', 'user', '--jq', '.login'], { cwd: path }).trim();
  const comments = ghPages(run, `repos/{owner}/{repo}/issues/${number}/comments?since=${since}`, { cwd: path });
  // GitHub stamps comments to the second; blockedAt has milliseconds. Round
  // down so a reply in the same second still counts (workhorse's own
  // comments are excluded by the marker, not by time).
  const after = Math.floor(Date.parse(since) / 1000) * 1000;
  return comments
    .filter((c) => c.user?.login === me && Date.parse(c.created_at) >= after && !String(c.body).includes(WORKHORSE_MARKER))
    .map((c) => ({ author: me, url: c.html_url, body: c.body, createdAt: c.created_at }));
}
