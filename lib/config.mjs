import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export class ConfigError extends Error {
  constructor(problems) {
    super(`workhorse config is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export function defaultConfigPath() {
  return process.env.WORKHORSE_CONFIG ?? join(PLUGIN_ROOT, 'workhorse.config.json');
}

const DEFAULT_TRANSITIONS = { start: 'In Progress', done: 'In Review' };

export function loadConfig(path = defaultConfigPath()) {
  if (!existsSync(path)) {
    throw new ConfigError([`config file not found: ${path} (copy workhorse.config.example.json)`]);
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new ConfigError([`config file is not valid JSON: ${path}: ${err.message}`]);
  }

  const problems = [];
  const projects = {};
  if (!raw.projects || typeof raw.projects !== 'object' || Object.keys(raw.projects).length === 0) {
    problems.push('projects: at least one Jira project must be mapped');
  }
  for (const [key, p] of Object.entries(raw.projects ?? {})) {
    const at = `projects.${key}`;
    if (typeof p.repo !== 'string' || !isAbsolute(p.repo)) {
      problems.push(`${at}.repo: must be an absolute path`);
    } else if (!existsSync(p.repo) || !statSync(p.repo).isDirectory()) {
      problems.push(`${at}.repo: directory does not exist: ${p.repo}`);
    }
    if (typeof p.testCommand !== 'string' || p.testCommand.trim() === '') {
      problems.push(`${at}.testCommand: required`);
    }
    if (p.copyFiles !== undefined && !Array.isArray(p.copyFiles)) {
      problems.push(`${at}.copyFiles: must be an array of paths`);
    }
    projects[key.toUpperCase()] = {
      repo: p.repo,
      baseBranch: p.baseBranch ?? 'main',
      setupCommand: p.setupCommand ?? null,
      copyFiles: p.copyFiles ?? [],
      testCommand: p.testCommand,
      runCommand: p.runCommand ?? null,
      transitions: { ...DEFAULT_TRANSITIONS, ...(p.transitions ?? {}) },
    };
  }
  for (const n of ['maxParallel', 'maxReviewRounds', 'copilotWaitMinutes']) {
    if (raw[n] !== undefined && !(Number.isInteger(raw[n]) && raw[n] >= 0)) {
      problems.push(`${n}: must be a non-negative integer`);
    }
  }
  if (problems.length) throw new ConfigError(problems);

  return {
    readyLabel: raw.readyLabel ?? 'agent-ready',
    maxParallel: raw.maxParallel ?? 3,
    maxReviewRounds: raw.maxReviewRounds ?? 3,
    copilotWaitMinutes: raw.copilotWaitMinutes ?? 10,
    projects,
  };
}

export function projectFor(config, issueKey) {
  const key = String(issueKey).split('-')[0].toUpperCase();
  const project = config.projects[key];
  return project ? { ...project, key } : null;
}
