import { spawnSync } from 'node:child_process';

// Default process runner. Everything that shells out takes `run` as a
// parameter so tests can substitute a fake.
export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    input: opts.input,
    timeout: opts.timeout,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: res.status ?? (res.error ? 127 : 1),
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error ? String(res.error.message) : ''),
  };
}

// Hand the terminal to a child process (for an interactive Claude session).
export function runInteractive(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: opts.cwd, stdio: 'inherit' });
  return res.status ?? (res.error ? 127 : 1);
}
