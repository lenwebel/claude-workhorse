import { readFileSync } from 'node:fs';
import { loadConfig } from './config.mjs';
import { listStages, writeStage } from './stage.mjs';
import { selectTickets } from './select.mjs';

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
    usage: 'stage <KEY> <stage> [--action <text>] [--round <n>] [--pr <url>]',
    run({ positional, flags }, deps) {
      const [key, stage] = positional;
      if (!key || !stage) return usageError(deps, this.usage);
      const patch = { stage };
      if (typeof flags.action === 'string') patch.lastAction = flags.action;
      if (flags.round !== undefined) patch.round = Number(flags.round);
      if (typeof flags.pr === 'string') patch.prUrl = flags.pr;
      const s = writeStage(key, patch);
      deps.stdout(`${s.key} ${s.stage}`);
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
};

export const registry = commands;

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

