import { readFileSync } from 'node:fs';
import { loadConfig, ticketSettings, PLUGIN_ROOT } from './config.mjs';
import { buildLaunch, claimTicket, parseLaunchId, portFor, runSetup } from './launch.mjs';
import { run as defaultRun, runInteractive } from './run.mjs';
import { listStages, readStage, removeStage, writeStage } from './stage.mjs';
import { selectTickets } from './select.mjs';
import { cleanup, formatTable, listSessions, reap, statusRows } from './sessions.mjs';
import { codexReview, listOpenThreads, listReviews, replyAndResolve, waitForChecks, waitForCopilot } from './github.mjs';

// Parse `--flag value` pairs after positional args.
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[name] = true;
      else { flags[name] = next; i++; }
    } else positional.push(a);
  }
  return { positional, flags };
}

const commands = {
  stage: {
    usage: 'stage <KEY> <stage> [--action <text>] [--round <n>] [--pr <url>] [--snapshot-file <path>]',
    run({ positional, flags }, deps) {
      const [key, stage] = positional;
      if (!key || !stage) return usageError(deps, this.usage);
      const patch = { stage };
      if (typeof flags.action === 'string') patch.lastAction = flags.action;
      if (flags.round !== undefined) patch.round = Number(flags.round);
      if (typeof flags.pr === 'string') patch.prUrl = flags.pr;
      if (typeof flags['snapshot-file'] === 'string') patch.snapshot = readFileSync(flags['snapshot-file'], 'utf8');
      const s = writeStage(key, patch);
      deps.stdout(`${s.key} ${s.stage}`);
      return 0;
    },
  },
  go: {
    usage: 'go [JQL or keys]   (open a Claude session with the plugin loaded and run /workhorse:go; no tickets means goJql: your To Do sprint tickets, highest priority first)',
    run({ positional }, deps) {
      const prompt = positional.length ? `/workhorse:go ${positional.join(' ')}` : '/workhorse:go';
      return deps.interactive('claude', ['--plugin-dir', PLUGIN_ROOT, prompt]);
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
    usage: 'repos   (the repos manifest: name, description, path, baseBranch and testCommand of each repo, as JSON)',
    run(_args, deps) {
      const { repos } = loadConfig();
      deps.stdout(JSON.stringify(Object.entries(repos).map(([name, r]) => ({
        name, description: r.description, path: r.path, baseBranch: r.baseBranch, testCommand: r.testCommand,
      })), null, 2));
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
    usage: 'launch <KEY> --repo <name>   (claim the ticket and start its coordinator session in that repo)',
    run({ positional, flags }, deps) {
      const [key] = positional;
      if (!key || typeof flags.repo !== 'string') return usageError(deps, this.usage);
      const config = loadConfig();
      const claim = claimTicket({ key, repo: flags.repo, config });
      if (!claim.ok) { deps.stderr(`${key}: not launched: ${claim.reason}`); return 3; }
      const l = buildLaunch({ key, project: ticketSettings(config, key, flags.repo), pluginDir: PLUGIN_ROOT });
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
    usage: 'status   (stop finished sessions, then print one row per ticket)',
    run(_args, deps) {
      const { stages, errors } = listStages();
      for (const e of errors) deps.stderr(`warning: unreadable stage file ${e.file}: ${e.error}`);
      reap({ stages, sessions: listSessions(deps.run), run: deps.run });
      const sessions = listSessions(deps.run);
      if (!sessions) deps.stderr('warning: `claude agents --json` failed; session column shows unknown');
      deps.stdout(stages.length ? formatTable(statusRows(stages, sessions)) : 'no tickets tracked');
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
      deps.stdout(JSON.stringify(listOpenThreads(positional[0], deps.run), null, 2));
      return 0;
    },
  },
  'pr-reviews': {
    usage: 'pr-reviews <prUrl>   (reviews, including Copilot overview bodies, as JSON)',
    run({ positional }, deps) {
      if (!positional[0]) return usageError(deps, this.usage);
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
      const result = waitForChecks(positional[0], { run: deps.run, ...(deps.checkOptions ?? {}) });
      deps.stdout(result);
      return result === 'failed' ? 1 : 0;
    },
  },
  'wait-copilot': {
    usage: 'wait-copilot <prUrl> --since <ISO time> [--minutes <n>]   (prints reviewed | timeout)',
    run({ positional, flags }, deps) {
      if (!positional[0] || typeof flags.since !== 'string') return usageError(deps, this.usage);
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
      const r = codexReview({ base: project.baseBranch, prUrl, cwd: deps.cwd(), run: deps.run });
      writeStage(key, { lastAction: r.posted ? 'codex review posted' : 'codex review failed' });
      deps.stdout(r.output);
      return r.posted ? 0 : 1;
    },
  },
};

export const registry = commands;

// A ticket's settings, with its repo from --repo or the stage record written
// at launch. Prints why and returns null when they cannot be resolved.
function settingsFor(config, key, repoFlag, deps) {
  const repo = typeof repoFlag === 'string' ? repoFlag : readStage(key)?.repo;
  if (!repo) { deps.stderr(`${key}: no repo recorded for this ticket (pass --repo <name>; \`workhorse repos\` lists them)`); return null; }
  const settings = ticketSettings(config, key, repo);
  if (!settings) {
    deps.stderr(config.repos[repo] ? `${key}: unmapped project` : `${key}: unknown repo ${repo} (not in the repos manifest)`);
    return null;
  }
  return settings;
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
  try {
    return await cmd.run(parseArgs(rest), d);
  } catch (err) {
    d.stderr(`workhorse ${name}: ${err.message}`);
    return 1;
  }
}

