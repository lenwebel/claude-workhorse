import { accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './config.mjs';
import { readStage } from './stage.mjs';
import { ticketFromCwd } from './ticket.mjs';

// A Jira key or a GitHub issue key (<repo name>-<number>). It goes into a
// shell command, so nothing else is allowed.
const TICKET_KEY = /^[A-Za-z0-9._-]+-\d+$/;
// The plugin path goes inside a single-quoted shell word and an AppleScript
// string, so it must not contain quotes, backslashes or control characters.
const QUOTABLE_PATH = /^[^'"\\\x00-\x1f]+$/;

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

// The notification text: the first question, and how many there are.
function questionSummary(stage) {
  const lines = String(stage.questions ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return stage.lastAction || 'blocked';
  const count = lines.filter((l) => /^\d+[.)]\s/.test(l)).length;
  return count > 1 ? `${count} questions. ${lines[0]}` : lines[0];
}

// The command that raises the notification for a Notification hook input, or
// null when this session should stay quiet. The plugin's hooks load in every
// Claude session, so only ticket worktrees notify, and only while the ticket
// is blocked: a coordinator also goes idle while it waits for CI or a review.
// A click opens Terminal on `workhorse answer KEY`, which shows the questions
// and takes the answer.
export function notifyCommand(input, findNotifier = findTerminalNotifier, stageOf = readStage, pluginRoot = PLUGIN_ROOT) {
  const key = ticketFromCwd(input?.cwd);
  return key ? blockedNotification(key, stageOf(key), findNotifier, pluginRoot) : null;
}

// The notification for a blocked ticket, or null when it is not blocked.
// `workhorse stage KEY blocked` raises it straight away, because the hook may
// not fire while the coordinator waits on `workhorse wait-answer`.
export function blockedNotification(key, stage, findNotifier = findTerminalNotifier, pluginRoot = PLUGIN_ROOT) {
  if (!TICKET_KEY.test(String(key)) || stage?.stage !== 'blocked') return null;
  const title = `${key} needs you`;
  const message = questionSummary(stage);

  const notifier = findNotifier();
  if (notifier) {
    const cli = QUOTABLE_PATH.test(pluginRoot) ? `(quoted form of "${pluginRoot}/bin/workhorse")` : '"workhorse"';
    const attach = `osascript -e 'tell application "Terminal" to do script ${cli} & " answer ${key}"' -e 'tell application "Terminal" to activate'`;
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
  // Editor rather than the answer prompt. Install terminal-notifier for that.
  const esc = (s) => s.replace(/["\\]/g, '\\$&');
  return { cmd: 'osascript', args: ['-e', `display notification "${esc(message)}" with title "${esc(title)}"`] };
}
