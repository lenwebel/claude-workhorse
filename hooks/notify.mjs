#!/usr/bin/env node
// Notification hook: raise a macOS notification for a ticket session that is
// waiting on its owner. Other sessions stay quiet (see lib/notify.mjs).
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { notifyCommand } from '../lib/notify.mjs';

try {
  const command = notifyCommand(JSON.parse(readFileSync(0, 'utf8')));
  if (command) spawnSync(command.cmd, command.args, { stdio: 'ignore' });
} catch {
  // Never fail the session over a notification.
}
