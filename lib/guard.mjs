// Pure rules for the PreToolUse guard. Agents may push their own branch and
// open PRs; they may not merge, force-push, delete remote branches, or push
// to a protected branch.

const SEPARATORS = ['&&', '||', ';', '|', '&', '\n'];

// Split a shell command into segments of tokens, honouring quotes.
function tokenise(command) {
  const segments = [[]];
  let token = '';
  let inToken = false;
  let quote = null;
  const flags = [false];
  const push = () => {
    if (inToken) segments[segments.length - 1].push(token);
    token = '';
    inToken = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'") {
      const next = command[i + 1];
      if (next === undefined) continue;
      if (next === '\n') { i++; continue; }
      if (!quote || '"\\$`'.includes(next)) { token += next; inToken = true; i++; continue; }
    }
    if (quote) {
      if (c === quote) { quote = null; continue; }
      if (quote === '"' && (c === '`' || (c === '$' && command[i + 1] === '('))) flags[flags.length - 1] = true;
      token += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; inToken = true; continue; }
    if (c === '`' || (c === '$' && command[i + 1] === '(')) flags[flags.length - 1] = true;
    const sep = SEPARATORS.find((s) => command.startsWith(s, i));
    if (sep) {
      push();
      segments.push([]);
      flags.push(false);
      i += sep.length - 1;
      continue;
    }
    if (/\s/.test(c)) { push(); continue; }
    token += c;
    inToken = true;
  }
  push();
  return { segments: segments.map((tokens, i) => ({ tokens, dynamic: flags[i] })), unbalanced: quote !== null };
}

const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const GLOBAL_FLAGS = new Set(['--no-pager', '-P', '-p', '--paginate', '--bare', '--no-replace-objects', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks']);
const PUSH_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

const REPO_CHANGING = new Set(['-C', '--git-dir', '--work-tree']);

function gitSubcommand(tokens) {
  let i = 1;
  let otherRepo = false;
  while (i < tokens.length) {
    const t = tokens[i];
    if (GLOBAL_WITH_VALUE.has(t)) {
      if (REPO_CHANGING.has(t) && !['.', './'].includes(tokens[i + 1])) otherRepo = true;
      i += 2;
      continue;
    }
    if (/^--(git-dir|work-tree)=/.test(t)) { otherRepo = true; i += 1; continue; }
    if (GLOBAL_FLAGS.has(t) || /^--(namespace|exec-path|config-env)=/.test(t)) { i += 1; continue; }
    break;
  }
  return { sub: tokens[i], rest: tokens.slice(i + 1), otherRepo };
}

// Bodies of $(...) and `...` substitutions (not nested).
function substitutions(command) {
  return [...command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map((m) => m[1] ?? m[2]);
}

function stripRef(ref) {
  return ref.replace(/^refs\/heads\//, '');
}

function checkPush(args, { currentBranch, protectedBranches }) {
  const deny = (reason) => ({ deny: true, reason });
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { positional.push(...args.slice(i + 1)); break; }
    if (PUSH_WITH_VALUE.has(a)) { i++; continue; }
    if (a === '--force' || a.startsWith('--force-with-lease') || a === '--force-if-includes') return deny('force push is not allowed');
    if (a === '--delete') return deny('delete remote branch is not allowed');
    if (a === '--all' || a === '--mirror' || a === '--prune' || a === '--branches') return deny(`bulk push (${a}) is not allowed; push only your ticket branch`);
    if (a.startsWith('--')) continue;
    if (a.startsWith('-') && a.length > 1) {
      if (a.slice(1).includes('f')) return deny('force push is not allowed');
      if (a.slice(1).includes('d')) return deny('delete remote branch is not allowed');
      continue;
    }
    positional.push(a);
  }
  const refspecs = positional.slice(1);
  const targets = [];
  if (refspecs.length === 0) targets.push(currentBranch);
  for (const spec of refspecs) {
    if (spec.startsWith('+')) return deny('force push is not allowed');
    if (spec.startsWith(':')) return deny('delete remote branch is not allowed');
    const dst = spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec;
    targets.push(dst === 'HEAD' ? currentBranch : stripRef(dst));
  }
  const hit = targets.find((t) => t && protectedBranches.includes(t));
  if (hit) return deny(`push to protected branch ${hit} is not allowed; push your ticket branch and open a PR`);
  return { deny: false };
}

export function checkCommand(command, { currentBranch, protectedBranches }) {
  for (const body of substitutions(String(command))) {
    const inner = checkCommand(body, { currentBranch, protectedBranches });
    if (inner.deny) return { deny: true, reason: `unparseable: command substitution would run a blocked command (${inner.reason})` };
  }
  const { segments, unbalanced } = tokenise(String(command));
  if (unbalanced) {
    return /\bgit\b[\s\S]*\bpush\b/.test(command)
      ? { deny: true, reason: 'unparseable push: unbalanced quotes' }
      : { deny: false };
  }
  let changedDir = false;
  for (const { tokens: raw, dynamic } of segments) {
    const start = raw.findIndex((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
    if (start === -1) continue;
    const tokens = raw.slice(start);
    if (tokens[0] === 'cd' || tokens[0] === 'pushd') { changedDir = true; continue; }
    if (tokens[0] === 'gh' && tokens[1] === 'pr' && tokens[2] === 'merge') {
      return { deny: true, reason: 'merge is not allowed; the owner merges PRs' };
    }
    if (tokens[0] !== 'git') continue;
    const { sub, rest, otherRepo } = gitSubcommand(tokens);
    if (sub !== 'push') continue;
    if (changedDir) return { deny: true, reason: 'push after cd in the same command; run git push on its own from the worktree' };
    if (otherRepo) return { deny: true, reason: 'push in another directory (git -C, --git-dir or --work-tree) is not allowed' };
    if (dynamic) return { deny: true, reason: 'unparseable push: command substitution in arguments' };
    const r = checkPush(rest, { currentBranch, protectedBranches });
    if (r.deny) return r;
  }
  return { deny: false };
}
