import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function treeDir(name) {
  return join(process.env.WORKHORSE_HOME ?? join(homedir(), '.workhorse'), 'trees', name);
}

// A read-only snapshot of a repo at the newest origin/<baseBranch>, for
// grooming to check tickets against. The owner's clone can sit on any branch,
// so reading it directly checks tickets against the wrong code. The snapshot
// is a detached linked worktree of the clone, kept outside it (so it is never
// mistaken for a ticket worktree) and reset on every call.
export function groomTree({ name, repo, run }) {
  const git = (cwd, ...args) => {
    const res = run('git', args, { cwd });
    if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(res.stderr || res.stdout).trim()}`);
    return res.stdout.trim();
  };
  const ref = `origin/${repo.baseBranch}`;
  git(repo.path, 'fetch', 'origin', repo.baseBranch);
  const path = treeDir(name);
  // A snapshot whose directory was deleted leaves a stale worktree entry,
  // and one whose entry was pruned leaves a plain directory: clear both.
  git(repo.path, 'worktree', 'prune');
  const registered = git(repo.path, 'worktree', 'list', '--porcelain')
    .split('\n').some((l) => l === `worktree ${path}`);
  if (!registered) {
    rmSync(path, { recursive: true, force: true });
    mkdirSync(join(path, '..'), { recursive: true });
    git(repo.path, 'worktree', 'add', '--detach', '--force', path, ref);
  } else {
    git(path, 'checkout', '--detach', '--force', ref);
    git(path, 'clean', '-fdx', '-q');
  }
  if (!existsSync(path)) throw new Error(`snapshot ${path} was not created`);
  return { repo: name, ref, sha: git(path, 'rev-parse', 'HEAD'), path };
}
