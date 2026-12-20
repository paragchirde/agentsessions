// Message search: query parsing, matching and snippets. Pure and client-safe,
// so the Sessions page highlights with the same terms the server matched.
import type { AgentId, SessionMessage, SessionMessages } from "@/lib/agents/types";

// Queries shorter than this (after trimming) don't search messages: one or
// two letters match nearly every transcript.
export const MIN_QUERY_LENGTH = 3;
const MAX_TERMS = 8;

// Lower-cased terms. Words are matched separately; "quoted phrases" are
// matched as written. Every term must appear somewhere in a session.
export function parseQuery(q: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  for (let m = re.exec(q); m; m = re.exec(q)) {
    const t = (m[1] ?? m[2]).replace(/\s+/g, " ").trim().toLowerCase();
    if (t && !terms.includes(t)) terms.push(t);
  }
  return terms.slice(0, MAX_TERMS);
}

export function searchable(q: string): boolean {
  return q.trim().length >= MIN_QUERY_LENGTH && parseQuery(q).length > 0;
}

export type Snippet = {
  role: SessionMessage["role"];
  at: string | null;
  text: string; // an excerpt around the first matched term
  before: boolean; // text was cut at the start
  after: boolean; // text was cut at the end
};

export type MessageHit = {
  agent: AgentId;
  id: string;
  matches: number; // messages that contain at least one term
  snippets: Snippet[];
};

const EXCERPT_BEFORE = 60;
const EXCERPT_AFTER = 140;

export function excerpt(m: SessionMessage, lower: string, terms: string[]): Snippet {
  let at = -1;
  let len = 0;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) {
      at = i;
      len = t.length;
    }
  }
  const start = Math.max(0, at - EXCERPT_BEFORE);
  const end = Math.min(m.text.length, Math.max(at, 0) + len + EXCERPT_AFTER);
  return { role: m.role, at: m.at, text: m.text.slice(start, end), before: start > 0, after: end < m.text.length };
}

// Lower-cased message text, kept per messages array: the readers cache those
// arrays per file, so repeat searches don't lower-case every transcript again.
const lowered = new WeakMap<SessionMessage[], string[]>();
function lowerTexts(messages: SessionMessage[]): string[] {
  let l = lowered.get(messages);
  if (!l) {
    l = messages.map((m) => m.text.toLowerCase());
    lowered.set(messages, l);
  }
  return l;
}

// Sessions where every term appears in some message, with up to
// `maxSnippets` excerpts from the messages that contain the most terms
// (earliest first among equals). Order follows the input.
export function matchSessions(
  sessions: SessionMessages[],
  terms: string[],
  { maxSnippets = 2 }: { maxSnippets?: number } = {},
): MessageHit[] {
  if (!terms.length) return [];
  const hits: MessageHit[] = [];
  for (const s of sessions) {
    const lowers = lowerTexts(s.messages);
    if (!terms.every((t) => lowers.some((l) => l.includes(t)))) continue;

    const scored: { i: number; n: number }[] = [];
    lowers.forEach((l, i) => {
      const n = terms.reduce((k, t) => k + (l.includes(t) ? 1 : 0), 0);
      if (n) scored.push({ i, n });
    });
    const best = [...scored].sort((a, b) => b.n - a.n || a.i - b.i).slice(0, maxSnippets);
    best.sort((a, b) => a.i - b.i);
    hits.push({
      agent: s.agent,
      id: s.id,
      matches: scored.length,
      snippets: best.map(({ i }) => excerpt(s.messages[i], lowers[i], terms)),
    });
  }
  return hits;
}

// Splits text into plain and matched runs, for highlighting.
export function highlight(text: string, terms: string[]): { text: string; match: boolean }[] {
  if (!terms.length || !text) return [{ text, match: false }];
  const lower = text.toLowerCase();
  // A few characters change length when lower-cased (İ becomes two), which
  // would shift every mark after them; show such text unmarked instead.
  if (lower.length !== text.length) return [{ text, match: false }];
  const marks: boolean[] = new Array(text.length).fill(false);
  for (const t of terms) {
    for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + t.length)) {
      for (let j = i; j < i + t.length; j++) marks[j] = true;
    }
  }
  const runs: { text: string; match: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.match === marks[i]) last.text += text[i];
    else runs.push({ text: text[i], match: marks[i] });
  }
  return runs;
}
