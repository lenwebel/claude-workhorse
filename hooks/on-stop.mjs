#!/usr/bin/env node
// Stop hook: once the coordinator has marked its ticket done, stop the
// session. Runs `claude stop` detached so this hook can return first.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { selfStopId } from '../lib/sessions.mjs';

try {
  const id = selfStopId(JSON.parse(readFileSync(0, 'utf8')));
  if (id) spawn('sh', ['-c', `sleep 3; claude stop ${id}`], { detached: true, stdio: 'ignore' }).unref();
} catch {
  // Ignore: `workhorse status` reaps done sessions anyway.
}
