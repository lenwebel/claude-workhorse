import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const STAGES = ['queued', 'setup', 'security', 'planning', 'developing', 'testing', 'pr-review', 'blocked', 'done'];

export function stageDir() {
  return join(process.env.WORKHORSE_HOME ?? join(homedir(), '.workhorse'), 'runs');
}

function fileFor(key) {
  return join(stageDir(), `${key}.json`);
}

const optional = (v, ok) => v === undefined || v === null || ok(v);

function parse(text) {
  const s = JSON.parse(text);
  const valid = s && typeof s === 'object'
    && typeof s.key === 'string'
    && STAGES.includes(s.stage)
    && optional(s.round, Number.isInteger)
    && optional(s.port, Number.isInteger)
    && optional(s.prUrl, (v) => typeof v === 'string')
    && optional(s.snapshot, (v) => typeof v === 'string')
    && optional(s.sessionId, (v) => typeof v === 'string')
    && optional(s.repo, (v) => typeof v === 'string')
    && optional(s.questions, (v) => typeof v === 'string')
    && optional(s.blockedAt, (v) => typeof v === 'string')
    && optional(s.lastAction, (v) => typeof v === 'string');
  if (!valid) throw new Error('not a valid stage record');
  return s;
}

export function readStage(key) {
  try {
    return parse(readFileSync(fileFor(key), 'utf8'));
  } catch {
    return null;
  }
}

export function writeStage(key, patch) {
  if (patch.stage !== undefined && !STAGES.includes(patch.stage)) {
    throw new Error(`unknown stage: ${patch.stage} (expected one of ${STAGES.join(', ')})`);
  }
  const prev = readStage(key) ?? { key, stage: 'queued', round: 0, lastAction: '', prUrl: null, snapshot: null };
  const now = new Date().toISOString();
  const next = { ...prev, ...patch, key, updatedAt: now };
  // Questions belong to one round of asking: stamped when asked (so earlier
  // replies are not read as answers to new questions), dropped when the
  // ticket moves on.
  if (patch.stage === 'blocked' && (prev.stage !== 'blocked' || patch.questions !== undefined)) next.blockedAt = now;
  if (patch.stage !== undefined && patch.stage !== 'blocked') { next.questions = null; next.blockedAt = null; }
  mkdirSync(stageDir(), { recursive: true });
  const tmp = `${fileFor(key)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, fileFor(key));
  return next;
}

export function listStages() {
  const stages = [];
  const errors = [];
  let files = [];
  try {
    files = readdirSync(stageDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return { stages, errors };
  }
  for (const file of files.sort()) {
    try {
      stages.push(parse(readFileSync(join(stageDir(), file), 'utf8')));
    } catch (err) {
      errors.push({ file, error: err.message });
    }
  }
  return { stages, errors };
}

export function removeStage(key) {
  rmSync(fileFor(key), { force: true });
}

// A ticket occupies a parallel slot until it has a PR or is done.
export function countsTowardCap(stage) {
  return stage.stage !== 'done' && !stage.prUrl;
}
