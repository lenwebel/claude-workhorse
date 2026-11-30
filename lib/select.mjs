import { projectFor } from './config.mjs';
import { countsTowardCap } from './stage.mjs';

// Why a single ticket cannot be started right now, ignoring the parallel cap
// and dependencies. Shared by selectTickets and claimTicket.
export function refusal(key, stages, config) {
  if (!projectFor(config, key)) return 'unmapped project';
  const s = stages.find((x) => x.key.toUpperCase() === key.toUpperCase());
  if (s?.stage === 'done') return 'already done';
  if (s) return 'already running';
  return null;
}

export function occupiedSlots(stages) {
  return stages.filter(countsTowardCap).length;
}

export function selectTickets({ tickets, stages, config }) {
  const launch = [];
  const skipped = [];
  let used = occupiedSlots(stages);
  for (const ticket of tickets) {
    const reason = refusal(ticket.key, stages, config);
    if (reason) { skipped.push({ key: ticket.key, reason }); continue; }
    const blocker = (ticket.blockedBy ?? []).find((b) => !b.done);
    if (blocker) { skipped.push({ key: ticket.key, reason: `blocked by ${blocker.key}` }); continue; }
    if (used >= config.maxParallel) { skipped.push({ key: ticket.key, reason: 'parallel limit reached' }); continue; }
    launch.push(ticket.key);
    used++;
  }
  return { launch, skipped };
}
