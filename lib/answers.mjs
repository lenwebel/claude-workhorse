// Answers to a blocked coordinator's questions. `workhorse answer` writes
// each one to its own file under <WORKHORSE_HOME>/answers/<KEY>/; the coordinator runs
// `workhorse wait-answer` in the background and wakes when one arrives, so
// the owner never has to attach to the session.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stageDir } from './stage.mjs';
import { ownerCommentsSince } from './issues.mjs';

function answerDir(key) {
  return join(dirname(stageDir()), 'answers', key);
}

// One file per answer, so answers sent at the same moment never overwrite
// each other. Names sort by time.
export function writeAnswer(key, text) {
  const dir = answerDir(key);
  mkdirSync(dir, { recursive: true });
  // Milliseconds first, then a monotonic clock so one process's answers in
  // the same millisecond keep their order.
  const name = `${String(Date.now()).padStart(15, '0')}-${String(process.hrtime.bigint()).padStart(20, '0')}-${process.pid}`;
  writeFileSync(join(dir, `${name}.tmp`), `${text.trim()}\n`);
  renameSync(join(dir, `${name}.tmp`), join(dir, `${name}.md`));
}

// Every pending answer, oldest first, removed so each is read once; null when
// there is none. Each file is claimed by renaming it before it is read.
export function takeAnswer(key) {
  const dir = answerDir(key);
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.md')).sort();
  } catch {
    return null;
  }
  const texts = [];
  for (const name of names) {
    const claimed = join(dir, `${name}.${process.pid}.taking`);
    try {
      renameSync(join(dir, name), claimed);
    } catch {
      continue;
    }
    texts.push(readFileSync(claimed, 'utf8').trim());
    rmSync(claimed, { force: true });
  }
  return texts.length ? texts.join('\n\n') : null;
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
