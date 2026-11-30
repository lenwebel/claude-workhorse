---
name: answer
description: Answer every workhorse ticket that is waiting on you, from one place, without attaching to sessions. Usage /workhorse:answer [KEY]
---

The owner's inbox for blocked coordinators.

1. If `$ARGUMENTS` names a ticket, run `workhorse questions --json --all` and keep only that one. Otherwise run `workhorse questions --json`: inside a repo from the manifest it lists that repo's tickets only (say so); elsewhere, every ticket. If nothing is waiting, say so and stop.
2. Summarise first: one line per waiting ticket (key, linked, and why it is blocked), and how many questions there are in all.
3. Then go through the questions one at a time, ticket by ticket: show the ticket key, the question and any context the owner needs, and wait for that answer before showing the next question. Where a question is about the code, you may read the ticket's worktree (`<repo path>/.claude/worktrees/<KEY>`, repo paths from `workhorse repos`) to give that context, but never decide for the owner. Keep their words; do not add decisions they did not make. If they skip a question, it stays open.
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
