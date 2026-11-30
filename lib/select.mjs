import { projectFor, repoFromLabels } from './config.mjs';
import { countsTowardCap } from './stage.mjs';

function ticketRefusal(key, stages, config) {
  if (!projectFor(config, key)) return 'unmapped project';
  const s = stages.find((x) => x.key.toUpperCase() === key.toUpperCase());
  if (s?.stage === 'done') return 'already done';
  if (s) return 'already running';
  return null;
}

function repoRefusal(config, repoName) {
  const repo = config.repos[repoName];
  if (!repo) return `unknown repo ${repoName} (not in the repos manifest)`;
  if (!repo.testCommand) return `repo ${repoName} has no testCommand`;
  return null;
}

// Why a single ticket cannot be started in the named repo right now, ignoring
// the parallel cap and dependencies. Shared by selectTickets and claimTicket.
export function refusal(key, stages, config, repoName) {
  return ticketRefusal(key, stages, config) ?? repoRefusal(config, repoName);
}

export function occupiedSlots(stages) {
  return stages.filter(countsTowardCap).length;
}

// tickets: [{ key, labels, blockedBy }]. Returns launch: [{ key, repo }].
export function selectTickets({ tickets, stages, config }) {
  const launch = [];
  const skipped = [];
  let used = occupiedSlots(stages);
  for (const ticket of tickets) {
    const label = repoFromLabels(ticket.labels);
    const reason = ticketRefusal(ticket.key, stages, config) ?? label.error ?? repoRefusal(config, label.repo);
    if (reason) { skipped.push({ key: ticket.key, reason }); continue; }
    const blocker = (ticket.blockedBy ?? []).find((b) => !b.done);
    if (blocker) { skipped.push({ key: ticket.key, reason: `blocked by ${blocker.key}` }); continue; }
    if (used >= config.maxParallel) { skipped.push({ key: ticket.key, reason: 'parallel limit reached' }); continue; }
    launch.push({ key: ticket.key, repo: label.repo });
    used++;
  }
  return { launch, skipped };
}
