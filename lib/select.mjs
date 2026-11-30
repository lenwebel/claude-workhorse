import { repoFromLabels, ticketRef } from './config.mjs';
import { countsTowardCap } from './stage.mjs';

function ticketRefusal(key, stages, config) {
  if (!ticketRef(config, key)) return 'unmapped project';
  const s = stages.find((x) => x.key.toUpperCase() === key.toUpperCase());
  if (s?.stage === 'done') return 'already done';
  if (s) return 'already running';
  return null;
}

function repoRefusal(config, repoName, tracker) {
  const repo = config.repos[repoName];
  if (!repo) return `unknown repo ${repoName} (not in the repos manifest)`;
  if ((repo.tracker ?? 'jira') !== tracker) return `repo ${repoName} takes ${repo.tracker === 'github' ? 'GitHub issues' : 'Jira tickets'} only`;
  if (!repo.testCommand) return `repo ${repoName} has no testCommand`;
  return null;
}

// A Jira-routed repo that lists its projects takes tickets from those only,
// so one client's ticket can never be routed into another client's repo.
function projectRefusal(config, key, repoName) {
  const ref = ticketRef(config, key);
  const projects = config.repos[repoName]?.projects;
  if (ref?.tracker !== 'jira' || !projects || projects.includes(ref.project.key)) return null;
  return `repo ${repoName} takes tickets from ${projects.join(', ')} only`;
}

// The repo a ticket goes to: a GitHub issue's own repo, or a Jira ticket's
// repo:<name> label. { repo } or { error }.
function repoFor(config, ticket) {
  const ref = ticketRef(config, ticket.key);
  if (ref?.tracker === 'github') return { repo: ref.repoName };
  return repoFromLabels(ticket.labels);
}

// Why a single ticket cannot be started in the named repo right now, ignoring
// the parallel cap and dependencies. Shared by selectTickets and claimTicket.
export function refusal(key, stages, config, repoName) {
  const ticket = ticketRefusal(key, stages, config);
  if (ticket) return ticket;
  const ref = ticketRef(config, key);
  if (ref.tracker === 'github' && repoName !== ref.repoName) return `${key} is an issue of ${ref.repoName}, not ${repoName}`;
  return repoRefusal(config, repoName, ref.tracker) ?? projectRefusal(config, key, repoName);
}

export function occupiedSlots(stages) {
  return stages.filter(countsTowardCap).length;
}

// Jira priority names and GitHub P0 to P4 labels on one scale, so tickets
// from both trackers share the parallel slots by priority. No priority sorts
// last.
const RANKS = { highest: 0, p0: 0, high: 1, p1: 1, medium: 2, p2: 2, low: 3, p3: 3, lowest: 4, p4: 4 };
export function priorityRank(priority) {
  return RANKS[String(priority ?? '').trim().toLowerCase()] ?? 5;
}

// tickets: [{ key, labels, blockedBy, priority? }]. Tickets are considered
// highest priority first, keeping the given order within a priority.
// Returns launch: [{ key, repo }].
export function selectTickets({ tickets, stages, config }) {
  const launch = [];
  const skipped = [];
  let used = occupiedSlots(stages);
  const ordered = tickets.map((t, i) => ({ t, i, rank: priorityRank(t.priority) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.t);
  for (const ticket of ordered) {
    const reason = ticketRefusal(ticket.key, stages, config);
    if (reason) { skipped.push({ key: ticket.key, reason }); continue; }
    const target = repoFor(config, ticket);
    const repoReason = target.error ?? repoRefusal(config, target.repo, ticketRef(config, ticket.key).tracker)
      ?? projectRefusal(config, ticket.key, target.repo);
    if (repoReason) { skipped.push({ key: ticket.key, reason: repoReason }); continue; }
    const blocker = (ticket.blockedBy ?? []).find((b) => !b.done);
    if (blocker) { skipped.push({ key: ticket.key, reason: `blocked by ${blocker.key}` }); continue; }
    if (used >= config.maxParallel) { skipped.push({ key: ticket.key, reason: 'parallel limit reached' }); continue; }
    launch.push({ key: ticket.key, repo: target.repo });
    used++;
  }
  return { launch, skipped };
}
