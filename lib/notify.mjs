import { accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { ticketFromCwd } from './ticket.mjs';

const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const DEFAULT_MESSAGE = 'Claude is waiting for your input';

// Hook sessions often run without Homebrew on PATH, so look in its usual
// prefixes too.
export function findTerminalNotifier(env = process.env) {
  const dirs = [...String(env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of dirs.filter(Boolean)) {
    const path = join(dir, 'terminal-notifier');
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here.
    }
  }
  return null;
}

// The command that raises the notification for a Notification hook input, or
// null when this session should stay quiet. The plugin's hooks load in every
// Claude session, so only ticket worktrees notify. The key goes into a shell
// command, so it must be a plain Jira key.
export function notifyCommand(input, findNotifier = findTerminalNotifier) {
  const key = ticketFromCwd(input?.cwd);
  if (!key || !JIRA_KEY.test(key)) return null;
  const title = `${key} needs you`;
  const message = String(input.message ?? DEFAULT_MESSAGE);

  const notifier = findNotifier();
  if (notifier) {
    const attach = `osascript -e 'tell application "Terminal" to do script "claude attach ${key}"' -e 'tell application "Terminal" to activate'`;
    return {
      cmd: notifier,
      args: [
        '-title', title,
        // terminal-notifier reads a message starting with - or [ as a flag.
        '-message', message.replace(/^([-[])/, '\\$1'),
        '-group', `workhorse-${key}`,
        '-execute', attach,
      ],
    };
  }

  // osascript notifications belong to Script Editor, so a click opens Script
  // Editor rather than the session. Install terminal-notifier for a click that
  // attaches.
  const esc = (s) => s.replace(/["\\]/g, '\\$&');
  return { cmd: 'osascript', args: ['-e', `display notification "${esc(message)}" with title "${esc(title)}"`] };
}
