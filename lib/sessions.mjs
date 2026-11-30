import { readStage, removeStage } from './stage.mjs';
import { ticketFromCwd } from './ticket.mjs';
import { SELF_STOP_WORKS } from './constants.mjs';

export function listSessions(run) {
  const res = run('claude', ['agents', '--json', '--all']);
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout).map(({ id, name, state, status, startedAt }) => ({
      id, name, state, status: status ?? null, startedAt,
    }));
  } catch {
    return null;
  }
}

// Latest session for a ticket, by stored id first, then by name.
function sessionFor(stage, sessions) {
  const byId = stage.sessionId && sessions.find((s) => s.id === stage.sessionId);
  if (byId) return byId;
  return sessions
    .filter((s) => s.name === stage.key)
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
}

// A session that finished its turn reports state "working" with status "idle".
function displayState(session) {
  if (session.state === 'working' && session.status === 'idle') return 'idle';
  return session.state ?? session.status ?? 'unknown';
}

export function statusRows(stages, sessions) {
  return [...stages]
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))
    .map((s) => {
      let session = 'unknown';
      if (sessions) {
        const match = sessionFor(s, sessions);
        session = match ? displayState(match) : 'none';
      }
      return { key: s.key, stage: s.stage, round: s.round ?? 0, lastAction: s.lastAction ?? '', prUrl: s.prUrl ?? null, session };
    });
}

export function formatTable(rows) {
  const header = ['TICKET', 'STAGE', 'ROUND', 'SESSION', 'PR', 'LAST ACTION'];
  const body = rows.map((r) => [r.key, r.stage, String(r.round), r.session, r.prUrl ?? '-', r.lastAction]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]))).join('  ').trimEnd();
  return [line(header), ...body.map(line)].join('\n');
}

export function reap({ stages, sessions, run }) {
  if (!sessions) return [];
  const stopped = [];
  for (const s of stages) {
    if (s.stage !== 'done') continue;
    const match = sessionFor(s, sessions);
    if (!match || match.state === 'stopped') continue;
    if (run('claude', ['stop', match.id]).status === 0) stopped.push(s.key);
  }
  return stopped;
}

export function cleanup({ stages, sessions, run, log = () => {} }) {
  const cleaned = [];
  if (!sessions) {
    log('session list unavailable (claude agents --json failed); nothing cleaned');
    return cleaned;
  }
  for (const s of stages) {
    if (s.stage !== 'done' || !s.prUrl) continue;
    const res = run('gh', ['pr', 'view', s.prUrl, '--json', 'state']);
    if (res.status !== 0) continue;
    let state;
    try { state = JSON.parse(res.stdout).state; } catch { continue; }
    if (state !== 'MERGED' && state !== 'CLOSED') continue;
    const match = sessionFor(s, sessions);
    if (match) {
      if (match.state !== 'stopped') run('claude', ['stop', match.id]);
      const rm = run('claude', ['rm', match.id]);
      if (rm.status !== 0) {
        log(`${s.key}: claude rm refused, worktree kept: ${(rm.stderr || rm.stdout).trim()}`);
        continue;
      }
    }
    removeStage(s.key);
    cleaned.push(s.key);
  }
  return cleaned;
}

// Stop hook: the short id to stop when this session's ticket is done.
export function selfStopId(input) {
  if (!SELF_STOP_WORKS) return null;
  const key = ticketFromCwd(input?.cwd);
  if (!key || typeof input.session_id !== 'string') return null;
  return readStage(key)?.stage === 'done' ? input.session_id.slice(0, 8) : null;
}
