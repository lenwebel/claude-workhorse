// Which tickets `/workhorse:go` works, from its arguments: nothing (the
// default: goJql plus your open issues in every GitHub-tracked repo), a JQL
// query, or a list of ticket keys, Jira project keys and repo names. A
// project key or a GitHub-tracked repo narrows the default to it. A
// Jira-routed repo cannot be narrowed in the search, because new tickets get
// their repo: label only when grooming routes them, so it searches the
// default and sets onlyRepos: only tickets grooming routes there are run.
import { ticketRef } from './config.mjs';

const DEFAULT_ORDER = 'priority DESC, created ASC';
const LOOKS_LIKE_JQL = /[=~<>!()]|\s(in|is|and|or|not|order\s+by)\s/i;

// Splits off the final ORDER BY, ignoring "order by" inside quoted text.
function splitOrder(jql) {
  let at = -1;
  let end = -1;
  for (const m of jql.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\border\s+by\b/gi)) {
    if (!/^["']/.test(m[0])) { at = m.index; end = m.index + m[0].length; }
  }
  if (at === -1) return { where: jql.trim(), order: DEFAULT_ORDER };
  return { where: jql.slice(0, at).trim(), order: jql.slice(end).trim() };
}

// { jql: string | null, github: [{ repo, numbers: number[] | null }], onlyRepos: string[] | null }.
// Throws on a word that is none of the above.
export function resolveTargets(config, words) {
  const text = words.join(' ').trim();
  const githubRepos = Object.keys(config.repos).filter((n) => config.repos[n].tracker === 'github');
  if (!text) return { jql: config.goJql, github: githubRepos.map((repo) => ({ repo, numbers: null })), onlyRepos: null };
  if (LOOKS_LIKE_JQL.test(text)) return { jql: text, github: [], onlyRepos: null };

  const jiraKeys = [];
  const scopes = [];
  const jiraRepos = [];
  const github = new Map();
  for (const word of text.split(/[\s,]+/).filter(Boolean)) {
    const ref = ticketRef(config, word);
    const repo = config.repos[word];
    if (ref?.tracker === 'jira') jiraKeys.push(word.toUpperCase());
    else if (ref?.tracker === 'github') {
      const entry = github.get(ref.repoName) ?? { repo: ref.repoName, numbers: [] };
      if (entry.numbers) entry.numbers.push(ref.number);
      github.set(ref.repoName, entry);
    } else if (config.projects[word.toUpperCase()]) scopes.push(`project = "${word.toUpperCase()}"`);
    else if (repo?.tracker === 'github') github.set(word, { repo: word, numbers: null });
    else if (repo) jiraRepos.push(word);
    else throw new Error(`${word} is not a ticket key, Jira project or repo in the config`);
  }

  const parts = [];
  if (jiraKeys.length) parts.push(`key in (${jiraKeys.join(', ')})`);
  let order = DEFAULT_ORDER;
  if (scopes.length || jiraRepos.length) {
    if (!config.goJql) throw new Error('no goJql to narrow: list a Jira project in the config');
    const base = splitOrder(config.goJql);
    order = base.order;
    // A Jira-routed repo cannot be narrowed by its repo: label (new tickets
    // have none yet), only to the projects it takes tickets from.
    for (const name of jiraRepos) {
      const projects = config.repos[name].projects;
      if (projects) scopes.push(`project in (${projects.map((k) => `"${k}"`).join(', ')})`);
    }
    parts.push(scopes.length ? `(${scopes.join(' OR ')}) AND (${base.where})` : base.where);
  }
  const jql = parts.length ? `${parts.length > 1 ? parts.map((p) => `(${p})`).join(' OR ') : parts[0]} ORDER BY ${order}` : null;
  const onlyRepos = jiraRepos.length ? jiraRepos : null;
  return { jql, github: [...github.values()], onlyRepos };
}
