#!/usr/bin/env node
// Notification hook: raise a macOS notification naming the ticket.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ticketFromCwd } from '../lib/ticket.mjs';

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const key = ticketFromCwd(input.cwd) ?? basename(input.cwd ?? 'workhorse');
  const esc = (s) => String(s).replace(/["\\]/g, '\\$&');
  const message = input.message ?? 'Claude is waiting for your input';
  spawnSync('osascript', ['-e', `display notification "${esc(message)}" with title "${esc(key)} needs you"`], { stdio: 'ignore' });
} catch {
  // Never fail the session over a notification.
}
