// Values fixed by the Task 1 spike. See docs/spike-findings.md.
export const COORDINATOR_AGENT = 'workhorse:coordinator';
// REST reviews API uses the [bot] suffix; GraphQL review threads do not.
export const COPILOT_LOGINS = ['copilot-pull-request-reviewer[bot]', 'copilot-pull-request-reviewer'];
// A Stop hook can stop its own session with `claude stop <short id>`
// (first 8 chars of session_id). Names are not accepted by stop/rm.
export const SELF_STOP_WORKS = true;
