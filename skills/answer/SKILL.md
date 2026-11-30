---
name: answer
description: Answer every workhorse ticket that is waiting on you, from one place, without attaching to sessions. Usage /workhorse:answer [KEY]
---

The owner's inbox for blocked coordinators.

1. Run `workhorse questions --json`. If `$ARGUMENTS` names a ticket, keep only that one. If nothing is waiting, say so and stop.
2. For each waiting ticket, show its key (linked), why it is blocked, and its numbered questions. Where a question is about the code, you may read the ticket's worktree (`<repo path>/.claude/worktrees/<KEY>`, repo paths from `workhorse repos`) to give the owner the context to decide, but never decide for them.
3. Take the owner's answers, all at once or ticket by ticket, in whatever form they give them. Keep their words; do not add decisions they did not make. If an answer leaves a question open, say which.
4. For each answered ticket, send the answer, numbered to match the questions, on stdin so no word is read as a flag:
   ```bash
   workhorse answer <KEY> <<'ANSWER'
   1. ...
   2. ...
   ANSWER
   ```
   The coordinator picks it up within seconds, records the questions and answers on the ticket and carries on.
5. Report which tickets were answered and which are still waiting.

A ticket with no questions recorded is blocked on something else (setup failure, a round cap): say so and point the owner at `claude attach <KEY>`. Write in Australian English with no em dashes.
