import { readFileSync, realpathSync } from 'node:fs';
import { loadConfig, ticketRef, ticketSettings, PLUGIN_ROOT } from './config.mjs';
import { buildLaunch, claimTicket, parseLaunchId, portFor, runSetup } from './launch.mjs';
import { run as defaultRun, runInteractive } from './run.mjs';
import { ticketFromCwd } from './ticket.mjs';
import { STAGES, listStages, readStage, removeStage, writeStage } from './stage.mjs';
import { selectTickets } from './select.mjs';
import { cleanup, formatTable, listSessions, reap, statusRows } from './sessions.mjs';
import { resolveTargets } from './targets.mjs';
import { groomTree } from './tree.mjs';
import { editLabels, listIssues } from './issues.mjs';
import { takeAnswer, waitForAnswer, writeAnswer } from './answers.mjs';
import { blockedNotification } from './notify.mjs';
import { checkClone, checkPrRepo, codexReview, listOpenThreads, listReviews, replyAndResolve, waitForChecks, waitForCopilot } from './github.mjs';

// Flags that never take a value, so `--ready shop` keeps `shop` positional.
const BOOLEAN_FLAGS = new Set(['ready', 'all', 'json']);

// Parse `--flag value` pairs after positional args.
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(name) || next === undefined || next.startsWith('--')) flags[name] = true;
      else { flags[name] = next; i++; }
    } else positional.push(a);
  }
  return { positional, flags };
}

const commands = {
  stage: {
    usage: 'stage <KEY> <stage> [--action <text>] [--round <n>] [--pr <url>] [--snapshot-file <path>] [--questions-file <path>]',
    run({ positional, flags }, deps) {
      const [key, stage] = positional;
      if (!key || !stage) return usageError(deps, this.usage);
      const patch = { stage };
      if (typeof flags.action === 'string') patch.lastAction = flags.action;
      if (flags.round !== undefined) patch.round = Number(flags.round);
      if (typeof flags.pr === 'string') {
        const settings = settingsFor(loadConfig(), key, undefined, deps);
        if (!settings) return 1;
        checkPrRepo(flags.pr, settings.repo, deps.run, key);
        patch.prUrl = flags.pr;
      }
      if (typeof flags['snapshot-file'] === 'string') patch.snapshot = readFileSync(flags['snapshot-file'], 'utf8');
      if (typeof flags['questions-file'] === 'string') {
        if (stage !== 'blocked') { deps.stderr('--questions-file goes with stage blocked'); return 2; }
        patch.questions = readFileSync(flags['questions-file'], 'utf8').trim();
      }
      // An answer still queued when the ticket moves on, or when new
      // questions are asked, belongs to the earlier questions: drop it.
      if (!STAGES.includes(stage)) { deps.stderr(`unknown stage: ${stage} (expected one of ${STAGES.join(', ')})`); return 2; }
      if (stage !== 'blocked' || patch.questions !== undefined) takeAnswer(key);
      const s = writeStage(key, patch);
      if (s.stage === 'blocked') deps.notify(blockedNotification(s.key, s));
      deps.stdout(`${s.key} ${s.stage}`);
      return 0;
    },
  },
  go: {
    usage: 'go [JQL | keys, projects, repos] [--all]   (open a Claude session with the plugin loaded and run /workhorse:go; inside a repo from the manifest, nothing means that repo only; elsewhere, or with --all, goJql plus your open issues in GitHub-tracked repos, highest priority first)',
    run({ positional, flags }, deps) {
      let words = positional;
      if (!words.length && !flags.all) {
        const here = repoAt(loadConfig(), deps.cwd(), deps.run);
        if (here) {
          deps.stderr(`workhorse go: working ${here} only (you are in it); \`workhorse go --all\` for everything`);
          words = [here];
        }
      }
      const prompt = words.length ? `/workhorse:go ${words.join(' ')}` : '/workhorse:go';
      return deps.interactive('claude', ['--dangerously-skip-permissions', '--plugin-dir', PLUGIN_ROOT, prompt]);
    },
  },
  config: {
    usage: 'config [KEY] [--repo <name>]   (print the config, or one ticket\'s settings: its project and repo merged with the global settings)',
    run({ positional, flags }, deps) {
      const config = loadConfig();
      if (!positional[0]) { deps.stdout(JSON.stringify(config, null, 2)); return 0; }
      const settings = settingsFor(config, positional[0], flags.repo, deps);
      if (!settings) return 1;
      const { projects, repos, ...globals } = config;
      deps.stdout(JSON.stringify({ ...globals, ...settings }, null, 2));
      return 0;
    },
  },
  repos: {
    usage: 'repos [--tracker jira|github] [--project KEY]   (the repos manifest as JSON; --project keeps the Jira repos that take that project\'s tickets)',
    run({ flags }, deps) {
      const { repos } = loadConfig();
      const project = typeof flags.project === 'string' ? flags.project.toUpperCase() : null;
      deps.stdout(JSON.stringify(Object.entries(repos)
        .filter(([, r]) => typeof flags.tracker !== 'string' || r.tracker === flags.tracker)
        .filter(([, r]) => !project || (r.tracker === 'jira' && (!r.projects || r.projects.includes(project))))
        .map(([name, r]) => ({
          name, tracker: r.tracker, projects: r.projects, github: r.github, description: r.description, path: r.path, baseBranch: r.baseBranch, testCommand: r.testCommand,
        })), null, 2));
      return 0;
    },
  },
  tree: {
    usage: 'tree <repo>   (fetch origin and print {repo, ref, sha, path}: a read-only worktree of <repo> at origin/<baseBranch>, for grooming to check tickets against)',
    run({ positional }, deps) {
      const [name] = positional;
      if (!name) return usageError(deps, this.usage);
      const repo = loadConfig().repos[name];
      if (!repo) { deps.stderr(`unknown repo ${name} (not in the repos manifest)`); return 1; }
      deps.stdout(JSON.stringify(groomTree({ name, repo, run: deps.run }), null, 2));
      return 0;
    },
  },
  targets: {
    usage: 'targets [JQL | keys, projects, repos]   (what /workhorse:go works: {jql, github: [{repo, numbers}]})',
    run({ positional }, deps) {
      deps.stdout(JSON.stringify(resolveTargets(loadConfig(), positional), null, 2));
      return 0;
    },
  },
  issues: {
    usage: 'issues [<repo> [numbers...]] [--ready]   (GitHub issues as tickets, highest priority first: your open ones by default, with --ready the ones labelled readyLabel, or the numbers given; --ready and numbers add blockedBy)',
    run({ positional, flags }, deps) {
      const config = loadConfig();
      const [only, ...rest] = positional;
      const names = only ? [only] : Object.keys(config.repos).filter((n) => config.repos[n].tracker === 'github');
      if (only && config.repos[only]?.tracker !== 'github') { deps.stderr(`${only} is not a repo with "tracker": "github"`); return 1; }
      const numbers = rest.length ? rest.map(Number) : null;
      if (numbers?.some((n) => !Number.isInteger(n) || n < 1)) return usageError(deps, this.usage);
      const filter = numbers ? { blockers: true } : (flags.ready ? { label: config.readyLabel, blockers: true } : { assignee: '@me' });
      for (const name of names) checkClone(config.repos[name].path, config.repos[name].github, deps.run);
      const all = names.flatMap((name) => listIssues({ repoName: name, path: config.repos[name].path, run: deps.run, numbers, ...filter }));
      deps.stdout(JSON.stringify(all, null, 2));
      return 0;
    },
  },
  issue: {
    usage: 'issue <KEY> [--body-file <path>]   (a GitHub issue ticket as JSON with its comments, or with --body-file replace its body; the clone is checked first)',
    run({ positional, flags }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const config = loadConfig();
      const ref = ticketRef(config, key);
      if (ref?.tracker !== 'github') { deps.stderr(`${key}: not a GitHub issue ticket`); return 1; }
      const repo = config.repos[ref.repoName];
      checkClone(repo.path, repo.github, deps.run);
      if (typeof flags['body-file'] === 'string') {
        const res = deps.run('gh', ['issue', 'edit', String(ref.number), '--body-file', flags['body-file']], { cwd: repo.path });
        if (res.status !== 0) { deps.stderr(`gh issue edit failed: ${(res.stderr || res.stdout).trim()}`); return 1; }
        deps.stdout(`${key} body updated`);
        return 0;
      }
      const res = deps.run('gh', ['issue', 'view', String(ref.number), '--json', 'number,title,body,comments,labels,url,state'], { cwd: repo.path });
      if (res.status !== 0) { deps.stderr(`gh issue view failed: ${(res.stderr || res.stdout).trim()}`); return 1; }
      deps.stdout(res.stdout.trim());
      return 0;
    },
  },
  label: {
    usage: 'label <KEY> [--add a,b] [--remove c,d]   (GitHub issue labels; creates missing labels)',
    run({ positional, flags }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const config = loadConfig();
      const ref = ticketRef(config, key);
      if (ref?.tracker !== 'github') { deps.stderr(`${key}: not a GitHub issue ticket (use the Atlassian connector for Jira labels)`); return 1; }
      const list = (v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
      checkClone(config.repos[ref.repoName].path, config.repos[ref.repoName].github, deps.run);
      editLabels({ number: ref.number, path: config.repos[ref.repoName].path, run: deps.run, add: list(flags.add), remove: list(flags.remove) });
      deps.stdout(`${key} labels updated`);
      return 0;
    },
  },
  questions: {
    usage: 'questions [--json] [--all]   (every blocked ticket and the questions it is waiting on you for; inside a repo from the manifest, that repo\'s tickets only unless --all)',
    run({ flags }, deps) {
      const stages = scopeStages(listStages().stages, [], flags, deps);
      const waiting = stages.filter((s) => s.stage === 'blocked')
        .map((s) => ({ key: s.key, since: s.blockedAt ?? s.updatedAt ?? null, why: s.lastAction ?? '', questions: s.questions ?? null }));
      if (flags.json) { deps.stdout(JSON.stringify(waiting, null, 2)); return 0; }
      if (!waiting.length) { deps.stdout('no ticket is waiting on you'); return 0; }
      deps.stdout(waiting.map((w) => [
        `${w.key}  blocked ${w.since ?? ''}: ${w.why}`,
        ...(w.questions ? w.questions.split('\n').map((l) => `  ${l}`) : ['  (no questions recorded: attach to see why)']),
        `  answer: workhorse answer ${w.key}`,
      ].join('\n')).join('\n\n'));
      return 0;
    },
  },
  answer: {
    usage: 'answer <KEY> [text]   (answer a blocked ticket\'s questions; with no text, shows them and reads your answer until Ctrl-D)',
    run({ positional }, deps) {
      const [key, ...words] = positional;
      if (!key) return usageError(deps, this.usage);
      const s = readStage(key);
      if (s?.stage !== 'blocked') {
        deps.stderr(`${key} is not waiting for an answer (${s ? `stage ${s.stage}` : 'not tracked'}); \`claude attach ${key}\` to talk to it`);
        return 1;
      }
      let text = words.join(' ');
      if (!text) {
        deps.stdout(`${key}: ${s.lastAction ?? ''}\n\n${s.questions ?? '(no questions recorded; `claude attach ' + key + '` to see the session)'}\n\nType your answer, then Ctrl-D on a new line:`);
        text = deps.stdin();
      }
      if (!text.trim()) { deps.stderr('empty answer, nothing sent'); return 1; }
      writeAnswer(key, text);
      deps.stdout(`answer queued for ${key}; its coordinator picks it up within a few seconds`);
      return 0;
    },
  },
  'wait-answer': {
    usage: 'wait-answer <KEY> [--minutes <n>]   (run by a blocked coordinator: waits for `workhorse answer` or, for a GitHub issue, your reply on it; prints how it came and the text, or timeout)',
    run({ positional, flags }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const config = loadConfig();
      const s = readStage(key);
      const settings = ticketSettings(config, key, s?.repo);
      const issue = settings?.issue ? { number: settings.issue, path: settings.repo } : null;
      if (issue) checkClone(settings.repo, settings.github, deps.run);
      const minutes = flags.minutes !== undefined ? Number(flags.minutes) : 60;
      const since = s?.blockedAt ?? new Date().toISOString();
      const r = waitForAnswer({ key, issue, since, run: deps.run, timeoutMs: minutes * 60000, ...(deps.answerOptions ?? {}) });
      if (r.via === 'timeout') deps.stdout('timeout');
      else if (r.via === 'github') deps.stdout(`answered on GitHub by ${r.author} (${r.url}):\n\n${r.text}`);
      else deps.stdout(`answered by the owner with workhorse answer:\n\n${r.text}`);
      return 0;
    },
  },
  select: {
    usage: 'select   (reads Ticket[] JSON on stdin, prints {launch, skipped})',
    run(_args, deps) {
      const tickets = JSON.parse(deps.stdin());
      const { stages, errors } = listStages();
      for (const e of errors) deps.stderr(`warning: unreadable stage file ${e.file}: ${e.error}`);
      deps.stdout(JSON.stringify(selectTickets({ tickets, stages, config: loadConfig() })));
      return 0;
    },
  },
  launch: {
    usage: 'launch <KEY> [--repo <name>]   (claim the ticket and start its coordinator session in that repo; a GitHub issue needs no --repo)',
    run({ positional, flags }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const config = loadConfig();
      const ref = ticketRef(config, key);
      const repo = typeof flags.repo === 'string' ? flags.repo : (ref?.tracker === 'github' ? ref.repoName : null);
      if (!repo && ref) return usageError(deps, this.usage);
      if (config.repos[repo]?.github) checkClone(config.repos[repo].path, config.repos[repo].github, deps.run);
      const claim = claimTicket({ key, repo, config });
      if (!claim.ok) { deps.stderr(`${key}: not launched: ${claim.reason}`); return 3; }
      const l = buildLaunch({ key, project: ticketSettings(config, key, repo), pluginDir: PLUGIN_ROOT });
      const res = deps.run(l.cmd, l.args, { cwd: l.cwd, input: '' });
      const id = parseLaunchId(res.stdout);
      if (res.status !== 0 || !id) {
        removeStage(key);
        deps.stderr(`${key}: claude failed to start (exit ${res.status}):\n${res.stderr}${res.stdout}`.trim());
        return 1;
      }
      writeStage(key, { sessionId: id, lastAction: 'session started' });
      deps.stdout(`${key} ${id}`);
      return 0;
    },
  },
  setup: {
    usage: 'setup <KEY>   (run inside the ticket worktree: reset to base, copy files, run setupCommand)',
    run({ positional }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const project = settingsFor(loadConfig(), key, undefined, deps);
      if (!project) return 1;
      // Setup resets a branch and copies files: only ever in this ticket's
      // own worktree of its own repo.
      const real = (x) => { try { return realpathSync(x); } catch { return x; } };
      const here = real(deps.cwd());
      if (ticketFromCwd(here) !== key || !here.startsWith(`${real(project.repo)}/.claude/worktrees/`)) {
        deps.stderr(`${key}: setup must run in ${project.repo}/.claude/worktrees/${key}, not ${deps.cwd()}`);
        return 1;
      }
      if (project.github) checkClone(deps.cwd(), project.github, deps.run);
      writeStage(key, { stage: 'setup', lastAction: 'preparing worktree' });
      const res = runSetup({ key, project, worktree: deps.cwd(), run: deps.run, log: deps.stderr });
      deps.stdout(JSON.stringify(res));
      return res.setupStatus ?? 0;
    },
  },
  port: {
    usage: 'port <KEY>',
    run({ positional }, deps) {
      if (!positional[0]) return usageError(deps, this.usage);
      deps.stdout(String(readStage(positional[0])?.port ?? portFor(positional[0])));
      return 0;
    },
  },
  status: {
    usage: 'status [KEY...] [--all]   (stop finished sessions, then print one row per ticket: the tickets named, else inside a repo from the manifest that repo\'s tickets, else or with --all every ticket)',
    run({ positional, flags }, deps) {
      const { stages: all, errors } = listStages();
      const stages = scopeStages(all, positional, flags, deps);
      for (const e of errors) deps.stderr(`warning: unreadable stage file ${e.file}: ${e.error}`);
      // Reap everywhere: the Stop hook relies on status to stop sessions it
      // missed, whichever repo you look from.
      reap({ stages: all, sessions: listSessions(deps.run), run: deps.run });
      const sessions = listSessions(deps.run);
      if (!sessions) deps.stderr('warning: `claude agents --json` failed; session column shows unknown');
      deps.stdout(stages.length ? formatTable(statusRows(stages, sessions)) : `no tickets tracked${stages === all ? '' : ' here'}`);
      return 0;
    },
  },
  reap: {
    usage: 'reap   (stop sessions whose ticket is done)',
    run(_args, deps) {
      const { stages } = listStages();
      for (const key of reap({ stages, sessions: listSessions(deps.run), run: deps.run })) deps.stdout(`stopped ${key}`);
      return 0;
    },
  },
  cleanup: {
    usage: 'cleanup   (remove sessions and worktrees whose PR is merged or closed)',
    run(_args, deps) {
      const { stages } = listStages();
      for (const key of cleanup({ stages, sessions: listSessions(deps.run), run: deps.run, log: deps.stderr })) deps.stdout(`cleaned ${key}`);
      return 0;
    },
  },
  'pr-threads': {
    usage: 'pr-threads <prUrl>   (unresolved review threads as JSON)',
    run({ positional }, deps) {
      if (!positional[0]) return usageError(deps, this.usage);
      guardPr(positional[0], deps);
      deps.stdout(JSON.stringify(listOpenThreads(positional[0], deps.run), null, 2));
      return 0;
    },
  },
  'pr-reviews': {
    usage: 'pr-reviews <prUrl>   (reviews, including Copilot overview bodies, as JSON)',
    run({ positional }, deps) {
      if (!positional[0]) return usageError(deps, this.usage);
      guardPr(positional[0], deps);
      deps.stdout(JSON.stringify(listReviews(positional[0], deps.run), null, 2));
      return 0;
    },
  },
  'pr-reply': {
    usage: 'pr-reply <threadId> --body <text>   (reply to a review thread and resolve it)',
    run({ positional, flags }, deps) {
      if (!positional[0] || typeof flags.body !== 'string') return usageError(deps, this.usage);
      replyAndResolve(positional[0], flags.body, deps.run);
      deps.stdout(`resolved ${positional[0]}`);
      return 0;
    },
  },
  'wait-checks': {
    usage: 'wait-checks <prUrl>   (prints green | failed | no-checks; exit 1 on failed)',
    run({ positional }, deps) {
      if (!positional[0]) return usageError(deps, this.usage);
      guardPr(positional[0], deps);
      const result = waitForChecks(positional[0], { run: deps.run, ...(deps.checkOptions ?? {}) });
      deps.stdout(result);
      return result === 'failed' ? 1 : 0;
    },
  },
  'wait-copilot': {
    usage: 'wait-copilot <prUrl> --since <ISO time> [--minutes <n>]   (prints reviewed | timeout)',
    run({ positional, flags }, deps) {
      if (!positional[0] || typeof flags.since !== 'string') return usageError(deps, this.usage);
      guardPr(positional[0], deps);
      const minutes = flags.minutes !== undefined ? Number(flags.minutes) : loadConfig().copilotWaitMinutes;
      deps.stdout(waitForCopilot(positional[0], { run: deps.run, since: flags.since, timeoutMs: minutes * 60000, ...(deps.checkOptions ?? {}) }));
      return 0;
    },
  },
  'codex-review': {
    usage: 'codex-review <KEY>   (run inside the worktree: Codex review against base, posted to the PR)',
    run({ positional }, deps) {
      const [key] = positional;
      if (!key) return usageError(deps, this.usage);
      const project = settingsFor(loadConfig(), key, undefined, deps);
      if (!project) return 1;
      const prUrl = readStage(key)?.prUrl;
      if (!prUrl) { deps.stderr(`${key}: needs a PR (workhorse stage ${key} pr-review --pr <url>)`); return 1; }
      const r = codexReview({ base: project.baseBranch, prUrl, cwd: deps.cwd(), run: deps.run, branch: key });
      writeStage(key, { lastAction: r.posted ? 'codex review posted' : 'codex review failed' });
      deps.stdout(r.output);
      return r.posted ? 0 : 1;
    },
  },
};

export const registry = commands;

// The tickets a status-like command shows: the keys given; else, inside a
// repo from the manifest, that repo's tickets; else, or with --all, all.
function scopeStages(all, keys, flags, deps) {
  if (keys.length) {
    const wanted = new Set(keys.map((k) => k.toUpperCase()));
    return all.filter((s) => wanted.has(s.key.toUpperCase()));
  }
  if (flags.all) return all;
  let here = null;
  try { here = repoAt(loadConfig(), deps.cwd(), deps.run); } catch { return all; }
  if (!here) return all;
  deps.stderr(`showing ${here} only (you are in it); --all for every ticket`);
  return all.filter((s) => s.repo === here);
}

// The manifest repo dir belongs to, or null: a folder inside its clone, or
// any linked worktree of it (found through git's shared .git directory, so
// worktrees kept elsewhere count too).
function repoAt(config, dir, run) {
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const at = real(dir);
  const repos = Object.entries(config.repos).map(([name, r]) => [name, real(r.path)]);
  const inside = repos.filter(([, p]) => at === p || at.startsWith(`${p}/`)).sort((a, b) => b[1].length - a[1].length)[0];
  if (inside) return inside[0];
  const res = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir });
  if (res.status !== 0) return null;
  const common = real(res.stdout.trim());
  const owner = repos.find(([, p]) => real(`${p}/.git`) === common);
  return owner ? owner[0] : null;
}

// A ticket's settings, with its repo from --repo or the stage record written
// at launch. Prints why and returns null when they cannot be resolved.
function settingsFor(config, key, repoFlag, deps) {
  const ref = ticketRef(config, key);
  const repo = typeof repoFlag === 'string' ? repoFlag : (readStage(key)?.repo ?? (ref?.tracker === 'github' ? ref.repoName : undefined));
  if (!repo) { deps.stderr(`${key}: no repo recorded for this ticket (pass --repo <name>; \`workhorse repos\` lists them)`); return null; }
  const settings = ticketSettings(config, key, repo);
  if (!settings) {
    let why = `unknown repo ${repo} (not in the repos manifest)`;
    if (!ref) why = 'unmapped project';
    else if (config.repos[repo]) why = `repo ${repo} does not take this ticket (wrong tracker, or a GitHub issue of another repo)`;
    deps.stderr(`${key}: ${why}`);
    return null;
  }
  return settings;
}

// Inside a ticket's worktree, a PR command may only touch that ticket's own
// PR: this catches a wrong address stored before stage --pr checked it.
function guardPr(prUrl, deps) {
  const key = ticketFromCwd(deps.cwd());
  if (key) checkPrRepo(prUrl, deps.cwd(), deps.run, key);
}

// The options a command's usage line names: flag -> whether it takes a value.
// Unknown options are refused rather than ignored, so a mistyped scope can
// never fall through to a default that covers everything.
function flagsOf(usage) {
  const flags = new Map();
  for (const m of usage.matchAll(/--([a-z-]+)(\s+[^\s\][(]+)?/g)) {
    flags.set(m[1], flags.get(m[1]) || (Boolean(m[2]) && !BOOLEAN_FLAGS.has(m[1])));
  }
  return flags;
}

function usageError(deps, usage) {
  deps.stderr(`usage: workhorse ${usage}`);
  return 2;
}

function printUsage(deps) {
  deps.stderr(['usage: workhorse <command>', ...Object.values(commands).map((c) => `  ${c.usage}`)].join('\n'));
}

export async function main(argv, deps = {}) {
  const d = {
    stdout: (s) => process.stdout.write(`${s}\n`),
    stderr: (s) => process.stderr.write(`${s}\n`),
    run: defaultRun,
    interactive: runInteractive,
    notify: (command) => { if (command) defaultRun(command.cmd, command.args); },
    cwd: () => process.cwd(),
    ...deps,
  };
  if (typeof d.stdin === 'string') { const text = d.stdin; d.stdin = () => text; }
  if (!d.stdin) d.stdin = () => readFileSync(0, 'utf8');
  const [name, ...rest] = argv;
  const cmd = commands[name];
  if (!cmd) {
    printUsage(d);
    return 2;
  }
  const args = parseArgs(rest);
  const known = flagsOf(cmd.usage);
  for (const [flag, value] of Object.entries(args.flags)) {
    if (!known.has(flag)) { d.stderr(`workhorse ${name}: unknown option --${flag}`); return usageError(d, cmd.usage); }
    if (known.get(flag) && value === true) { d.stderr(`workhorse ${name}: --${flag} needs a value`); return usageError(d, cmd.usage); }
  }
  try {
    return await cmd.run(args, d);
  } catch (err) {
    d.stderr(`workhorse ${name}: ${err.message}`);
    return 1;
  }
}

