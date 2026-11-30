#!/usr/bin/env node
// PreToolUse hook: deny merges, force pushes, remote branch deletion and
// pushes to protected branches. Never fails closed on bad input: an
// unreadable payload is not a Bash command we can judge.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checkCommand } from '../lib/guard.mjs';
import { ticketFromCwd } from '../lib/ticket.mjs';
import { loadConfig, ticketSettings } from '../lib/config.mjs';
import { readStage } from '../lib/stage.mjs';

let input;
try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { process.exit(0); }
if (input?.tool_name !== 'Bash') process.exit(0);

const cwd = input.cwd || process.cwd();
const protectedBranches = ['main', 'master'];
const key = ticketFromCwd(cwd);
if (key) {
  try {
    const base = ticketSettings(loadConfig(), key, readStage(key)?.repo)?.baseBranch;
    if (base && !protectedBranches.includes(base)) protectedBranches.push(base);
  } catch { /* no config: defaults only */ }
}
const git = spawnSync('git', ['-C', cwd, 'branch', '--show-current'], { encoding: 'utf8' });
const currentBranch = git.status === 0 ? git.stdout.trim() || null : null;

const result = checkCommand(input.tool_input?.command ?? '', { currentBranch, protectedBranches });
if (result.deny) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `workhorse guard: ${result.reason}` },
  }));
}
