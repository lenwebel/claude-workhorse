import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tempDir(prefix = 'wh-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

// Point the stage store at a fresh directory for one test.
export function useTempHome() {
  const home = tempDir('wh-home-');
  mkdirSync(join(home, 'runs'), { recursive: true });
  process.env.WORKHORSE_HOME = home;
  return home;
}
