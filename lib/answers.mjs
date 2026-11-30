// Answers to a blocked coordinator's questions. `workhorse answer` writes
// them to <WORKHORSE_HOME>/answers/<KEY>.md; the coordinator runs
// `workhorse wait-answer` in the background and wakes when one arrives, so
// the owner never has to attach to the session.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stageDir } from './stage.mjs';
import { ownerCommentsSince } from './issues.mjs';

function answerFile(key) {
  return join(dirname(stageDir()), 'answers', `${key}.md`);
}

export function writeAnswer(key, text) {
  const file = answerFile(key);
  mkdirSync(dirname(file), { recursive: true });
  const prev = existsSync(file) ? `${readFileSync(file, 'utf8').trimEnd()}\n\n` : '';
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${prev}${text.trim()}\n`);
  renameSync(tmp, file);
}

// The pending answer, removed so it is read once; null when there is none.
// Claims the file by renaming it first, so an answer written while this one
// is being read lands in a fresh file instead of being deleted.
export function takeAnswer(key) {
  const file = answerFile(key);
  const claimed = `${file}.${process.pid}.taking`;
  try {
    renameSync(file, claimed);
  } catch {
    return null;
  }
  const text = readFileSync(claimed, 'utf8');
  rmSync(claimed, { force: true });
  return text.trim();
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Waits for the owner's answer: one from `workhorse answer`, or (for a GitHub
// issue) a comment by the owner on the issue after `since`. Returns
// { via: 'workhorse answer', text } | { via: 'github', author, url, text } |
// { via: 'timeout' }.
export function waitForAnswer({
  key, issue = null, since, run, timeoutMs, pollMs = 5000, githubPollMs = 60000, sleep = sleepMs, now = Date.now,
}) {
  const started = now();
  let lastGithub = -Infinity;
  for (;;) {
    const text = takeAnswer(key);
    if (text) return { via: 'workhorse answer', text };
    if (issue && now() - lastGithub >= githubPollMs) {
      lastGithub = now();
      const [first, ...rest] = ownerCommentsSince({ ...issue, run, since });
      if (first) {
        const all = [first, ...rest];
        return { via: 'github', author: first.author, url: first.url, text: all.map((c) => c.body.trim()).join('\n\n') };
      }
    }
    if (now() - started >= timeoutMs) return { via: 'timeout' };
    sleep(pollMs);
  }
}
