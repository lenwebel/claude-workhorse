import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// A ticket names its repo with one Jira label of this form, set by grooming.
export const REPO_LABEL_PREFIX = 'repo:';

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

// What `workhorse go` with no tickets works: your To Do tickets in the open
// sprint, in the listed projects only, highest priority first. In Progress
// and In Review tickets are left alone because a person or an earlier run
// already owns them.
export function defaultGoJql(projectKeys) {
  if (!projectKeys.length) return null;
  return `project in (${projectKeys.map((k) => `"${k}"`).join(', ')}) AND assignee = currentUser() AND sprint in openSprints() `
    + 'AND statusCategory = "To Do" AND (labels is EMPTY OR labels not in ("agent-working", "agent-done")) ORDER BY priority DESC, created ASC';
}
// What `/workhorse:run` starts from Jira by default: ready tickets in the
// listed projects only.
export function readyJql(projectKeys, readyLabel) {
  if (!projectKeys.length) return null;
  return `project in (${projectKeys.map((k) => `"${k}"`).join(', ')}) AND labels = "${readyLabel}" `
    + 'AND labels not in ("agent-working", "agent-done") AND statusCategory != Done ORDER BY priority DESC, created ASC';
}

const REPO_NAME = /^[A-Za-z0-9._-]+$/;
export const TRACKERS = ['jira', 'github'];
const isText = (v) => typeof v === 'string' && v.trim() !== '';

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
  if (Object.values(raw.projects ?? {}).some((p) => p && 'repo' in p)) {
    problems.push('projects.<KEY>.repo is no longer used: move each repo into the "repos" manifest (see workhorse.config.example.json)');
  }

  const projects = {};
  const githubRepos = Object.values(raw.repos ?? {}).filter((r) => r?.tracker === 'github');
  if (Object.keys(raw.projects ?? {}).length === 0 && githubRepos.length === 0) {
    problems.push('projects: at least one Jira project must be listed (or a repo with "tracker": "github")');
  }
  for (const [key, p] of Object.entries(raw.projects ?? {})) {
    projects[key.toUpperCase()] = { transitions: { ...DEFAULT_TRANSITIONS, ...(p?.transitions ?? {}) } };
  }

  const repos = {};
  if (!raw.repos || typeof raw.repos !== 'object' || Object.keys(raw.repos).length === 0) {
    problems.push('repos: at least one repo must be listed');
  }
  for (const [name, r] of Object.entries(raw.repos ?? {})) {
    const at = `repos.${name}`;
    if (!REPO_NAME.test(name)) problems.push(`${at}: name may only use letters, digits, ".", "_" and "-" (it becomes a Jira label)`);
    // Names must never read as a ticket key or a project key, or a key or
    // scope could pick the wrong repo or tracker.
    if (/-\d+$/.test(name)) problems.push(`${at}: name must not end in -<number> (it would read as a ticket key)`);
    if (Object.keys(raw.projects ?? {}).some((k) => k.toUpperCase() === name.toUpperCase())) {
      problems.push(`${at}: a repo cannot share its name with a Jira project`);
    }
    if (r.projects !== undefined && !(Array.isArray(r.projects) && r.projects.every(isText))) {
      problems.push(`${at}.projects: must be a list of Jira project keys`);
    } else if (r.projects?.some((k) => !Object.keys(raw.projects ?? {}).some((p) => p.toUpperCase() === k.toUpperCase()))) {
      problems.push(`${at}.projects: every key must be listed under projects`);
    }
    if (typeof r.path !== 'string' || !isAbsolute(r.path)) {
      problems.push(`${at}.path: must be an absolute path`);
    } else if (!existsSync(r.path) || !statSync(r.path).isDirectory()) {
      problems.push(`${at}.path: directory does not exist: ${r.path}`);
    }
    if (!isText(r.description)) problems.push(`${at}.description: required (grooming routes tickets on it)`);
    if (r.testCommand !== undefined && r.testCommand !== null && !isText(r.testCommand)) {
      problems.push(`${at}.testCommand: must be a command or null`);
    }
    if (r.copyFiles !== undefined && !Array.isArray(r.copyFiles)) problems.push(`${at}.copyFiles: must be an array of paths`);
    const tracker = r.tracker ?? 'jira';
    if (!TRACKERS.includes(tracker)) problems.push(`${at}.tracker: must be one of ${TRACKERS.join(', ')}`);
    if (tracker === 'github' && r.projects !== undefined) problems.push(`${at}.projects: only for Jira-routed repos`);
    // With several Jira projects (often several clients), each Jira repo
    // must say whose tickets it takes; with one, that is implied.
    if (tracker === 'jira' && r.projects === undefined && Object.keys(raw.projects ?? {}).length > 1) {
      problems.push(`${at}.projects: required when more than one Jira project is listed (which projects' tickets may run here)`);
    }
    // A GitHub-tracked repo names its GitHub repo, and the clone is checked
    // against it, so a wrong path can never act on another repo's issues.
    const validGithub = typeof r.github === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r.github);
    if (tracker === 'github' && !validGithub) problems.push(`${at}.github: required for "tracker": "github", as "owner/name"`);
    if (tracker === 'jira' && r.github !== undefined && !validGithub) problems.push(`${at}.github: must be "owner/name"`);
    repos[name] = {
      tracker,
      projects: r.projects ? r.projects.map((k) => k.toUpperCase()) : null,
      github: r.github ?? null,
      path: r.path,
      description: r.description,
      baseBranch: r.baseBranch ?? 'main',
      setupCommand: r.setupCommand ?? null,
      copyFiles: r.copyFiles ?? [],
      testCommand: r.testCommand ?? null,
      runCommand: r.runCommand ?? null,
    };
  }

  const byPath = new Map();
  for (const [name, r] of Object.entries(raw.repos ?? {})) {
    if (typeof r?.path !== 'string' || !existsSync(r.path)) continue;
    const real = realpathSync(r.path);
    if (byPath.has(real)) problems.push(`repos.${name}.path: same clone as repos.${byPath.get(real)} (one repo, one manifest entry)`);
    else byPath.set(real, name);
  }
  if (raw.goJql !== undefined && !isText(raw.goJql)) problems.push('goJql: must be a JQL query');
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
    goJql: raw.goJql ?? defaultGoJql(Object.keys(projects)),
    readyJql: readyJql(Object.keys(projects), raw.readyLabel ?? 'agent-ready'),
    projects,
    repos,
  };
}

// What a ticket key refers to: a GitHub issue of a repo with tracker github
// (<repo name>-<number>), a Jira ticket in a listed project, or null.
export function ticketRef(config, issueKey) {
  const m = /^(.+)-(\d+)$/.exec(String(issueKey));
  if (!m) return null;
  const repo = config.repos[m[1]];
  if (repo?.tracker === 'github') return { tracker: 'github', repoName: m[1], number: Number(m[2]) };
  const project = projectFor(config, issueKey);
  return project ? { tracker: 'jira', project } : null;
}

export function projectFor(config, issueKey) {
  const key = String(issueKey).split('-')[0].toUpperCase();
  const project = config.projects[key];
  return project ? { ...project, key } : null;
}

// The repo a ticket's labels name: { repo } or { error }.
export function repoFromLabels(labels = []) {
  const names = [...new Set(labels.filter((l) => typeof l === 'string' && l.startsWith(REPO_LABEL_PREFIX))
    .map((l) => l.slice(REPO_LABEL_PREFIX.length)))];
  if (names.length === 0) return { error: `no ${REPO_LABEL_PREFIX}<name> label` };
  if (names.length > 1) return { error: `several repo labels (${names.join(', ')}): split the ticket` };
  return { repo: names[0] };
}

// Everything a ticket's session needs: the repo's settings, with `repo` the
// repo's absolute path, plus its Jira project's transitions or its GitHub
// issue number. A GitHub issue always lives in its own repo, so repoName may
// be left out for one. Null when the ticket is unknown, the repo is not in
// the manifest, or the repo does not take tickets from that tracker.
export function ticketSettings(config, issueKey, repoName) {
  const ref = ticketRef(config, issueKey);
  if (!ref) return null;
  const name = ref.tracker === 'github' ? (repoName ?? ref.repoName) : repoName;
  if (ref.tracker === 'github' && name !== ref.repoName) return null;
  const repo = name ? config.repos[name] : null;
  if (!repo || (repo.tracker ?? 'jira') !== ref.tracker) return null;
  if (ref.tracker === 'jira' && repo.projects && !repo.projects.includes(ref.project.key)) return null;
  const { path, description, projects, github, ...rest } = repo;
  if (ref.tracker === 'github') return { issue: ref.number, github, repoName: name, repo: path, ...rest };
  return { key: ref.project.key, transitions: ref.project.transitions, github, repoName: name, repo: path, ...rest };
}
