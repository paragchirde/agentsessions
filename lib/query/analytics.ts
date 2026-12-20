// Analytics views: joins the metadata plane (our sessions: project, branch,
// tools) to the accounting plane (UsageReport: tokens, cost) on
// (agent, usageKey). Pure functions, no I/O.
//
// Every number covers one window. The report's per-session usage is already
// cut to that window by ccusage (it filters entries, not sessions), so a
// session that spans the window's first day counts only its usage inside it.
import { addTokens, localDay, zeroTokens } from "@/lib/agents/parse-utils";
import { agentLabel, type SessionSummary, type TokenStats } from "@/lib/agents/types";
import { totalTokens, type UsageReport } from "@/lib/usage/types";
import { parseDay } from "./buckets";
import { distribution, type Distribution } from "./stats";

export const UNATTRIBUTED = "unattributed";

type Costed = { tokens: TokenStats; total: number; cost: number | null };

export type ModelRow = Costed & { model: string; sessions: number; priced: boolean };
export type AgentRow = Costed & { agent: string; label: string; sessions: number; browsable: number };
export type ProjectRow = Costed & {
  key: string; // projectPath, or UNATTRIBUTED
  projectName: string;
  projectPath: string | null;
  agents: string[];
  sessions: number;
};
export type BranchRow = Costed & {
  projectName: string;
  projectPath: string;
  branch: string;
  sessions: number;
};
export type DayAgent = { agent: string; total: number; cost: number | null };
export type DayRow = {
  date: string;
  total: number;
  cost: number | null;
  sessions: number;
  agents: DayAgent[]; // per-agent split of the day, largest first
};

// The selected window against the same-length window before it.
export type PeriodStats = {
  days: number; // days in the window (for all time, since the first usage)
  activeDays: number; // days with any usage
  cost: number | null;
  total: number;
  sessions: number; // sessions with any activity in the window
  prevCost: number | null;
  prevTotal: number;
  prevSessions: number;
  hasPrev: boolean; // the earlier window has any usage at all
};

export type AnalyticsWindow = {
  days: number | null; // null = all time
  since: string; // first day of the window (YYYY-MM-DD)
  until: string; // today
};
export type ToolRow = { tool: string; count: number };

export type AnalyticsView = {
  source: UsageReport["source"];
  degraded: UsageReport["degraded"];
  pricing: UsageReport["pricing"];
  ccusageVersion: string | null;
  versionWarning: string | null;
  window: AnalyticsWindow;
  totals: Costed & {
    sessions: number; // sessions with usage in the window, or activity when the source has none
    browsable: number; // listable sessions active in the window
    messages: number;
    toolCalls: number;
    models: number;
    agents: number;
  };
  unpricedModels: string[];
  period: PeriodStats;
  // Share of prompt tokens served from cache: cacheRead / (input + cacheRead + cacheWrite).
  cacheHitRate: number | null;
  // Per-session cost (tokens when there are no prices) across the window.
  distribution: Distribution | null;
  byModel: ModelRow[];
  byAgent: AgentRow[];
  byProject: ProjectRow[];
  byBranch: BranchRow[];
  byTool: ToolRow[]; // from sessions active in the window (whole sessions)
  byDay: DayRow[]; // every day of the window, oldest first
};

const key = (agent: string, usageKey: string) => `${agent}\u0000${usageKey}`;

// Sum costs where known. Stays null only when nothing in the group is priced.
function addCost(into: number | null, cost: number | null): number | null {
  if (cost === null) return into;
  return (into ?? 0) + cost;
}

function costed(): Costed {
  return { tokens: zeroTokens(), total: 0, cost: null };
}

function add(into: Costed, tokens: TokenStats, cost: number | null) {
  addTokens(into.tokens, tokens);
  into.total = totalTokens(into.tokens);
  into.cost = addCost(into.cost, cost);
}

// Rank by cost when there is any, then by token volume, then by name so ties
// always come out in the same order.
function byCostThenTokens<T extends Costed>(name: (r: T) => string) {
  return (a: T, b: T) => (b.cost ?? -1) - (a.cost ?? -1) || b.total - a.total || name(a).localeCompare(name(b));
}

function daysBetween(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

// `days` = the last N days including today; null = all time. `usage` must
// already be cut to the same window (see getUsageReport's `since`), with its
// daily series reaching back twice as far for the comparison.
export function buildAnalytics(
  sessions: SessionSummary[],
  usage: UsageReport,
  opts: { days: number | null; now?: Date },
): AnalyticsView {
  const now = opts.now ?? new Date();
  const today = localDay(now.getTime());
  const firstUsage = usage.days.find((d) => totalTokens(d.tokens) > 0)?.date ?? today;
  const span = opts.days ?? Math.max(daysBetween(firstUsage, today) + 1, 1);
  const since = (() => {
    const d = new Date(now);
    d.setDate(now.getDate() - (span - 1));
    return localDay(d.getTime());
  })();
  const inWindow = (s: SessionSummary) =>
    opts.days === null ||
    s.daily.some((d) => d.date >= since) ||
    (!s.daily.length && !!s.lastTimestamp && localDay(s.lastTimestamp) >= since);
  const listable = new Map<string, number>();
  for (const s of sessions) listable.set(s.agent, (listable.get(s.agent) ?? 0) + 1);
  const active = sessions.filter(inWindow);

  const meta = new Map(sessions.map((s) => [key(s.agent, s.usageKey), s]));

  const totals = {
    ...costed(),
    sessions: 0,
    browsable: active.length,
    messages: 0,
    toolCalls: 0,
    models: 0,
    agents: 0,
  };
  const models = new Map<string, ModelRow>();
  const agents = new Map<string, AgentRow>();
  const projects = new Map<string, ProjectRow>();
  const branches = new Map<string, BranchRow>();
  const seen = new Set<string>();

  const agentRow = (agent: string) => {
    let row = agents.get(agent);
    if (!row) {
      row = { ...costed(), agent, label: agentLabel(agent), sessions: 0, browsable: listable.get(agent) ?? 0 };
      agents.set(agent, row);
    }
    return row;
  };

  for (const u of usage.sessions) {
    const k = key(u.agent, u.usageKey);
    seen.add(k);
    const s = meta.get(k);
    add(totals, u.tokens, u.cost);

    for (const m of u.models) {
      let row = models.get(m.model);
      if (!row) {
        row = { ...costed(), model: m.model, sessions: 0, priced: false };
        models.set(m.model, row);
      }
      add(row, m.tokens, m.cost);
      row.sessions += 1;
      if (m.cost !== null) row.priced = true;
    }

    const a = agentRow(u.agent);
    add(a, u.tokens, u.cost);
    a.sessions += 1;

    const pkey = s ? s.projectRoot : UNATTRIBUTED;
    let p = projects.get(pkey);
    if (!p) {
      p = {
        ...costed(),
        key: pkey,
        projectName: s ? s.projectName : "Unattributed",
        projectPath: s ? s.projectRoot : null,
        agents: [],
        sessions: 0,
      };
      projects.set(pkey, p);
    }
    add(p, u.tokens, u.cost);
    p.sessions += 1;
    if (!p.agents.includes(u.agent)) p.agents.push(u.agent);

    if (s?.gitBranch) {
      const bkey = `${s.projectRoot}\u0000${s.gitBranch}`;
      let b = branches.get(bkey);
      if (!b) {
        b = { ...costed(), projectName: s.projectName, projectPath: s.projectRoot, branch: s.gitBranch, sessions: 0 };
        branches.set(bkey, b);
      }
      add(b, u.tokens, u.cost);
      b.sessions += 1;
    }
  }

  const tools = new Map<string, number>();
  for (const s of active) {
    totals.messages += s.messageCount;
    totals.toolCalls += s.toolCalls;
    seen.add(key(s.agent, s.usageKey));
    for (const [tool, n] of Object.entries(s.tools)) tools.set(tool, (tools.get(tool) ?? 0) + n);
  }
  const sessionsByDay = new Map<string, number>();
  for (const s of sessions) {
    const days = new Set(s.daily.map((d) => d.date));
    if (!days.size && s.lastTimestamp) days.add(localDay(s.lastTimestamp));
    for (const d of days) sessionsByDay.set(d, (sessionsByDay.get(d) ?? 0) + 1);
  }
  totals.sessions = seen.size;
  totals.models = models.size;
  totals.agents = agents.size;

  // Continuous series for the window and the one before it, so quiet days
  // render as empty columns and the comparison covers equal spans.
  const usageByDay = new Map(usage.days.map((d) => [d.date, d]));
  const priced = usage.source === "ccusage";
  const series = (from: number, to: number): DayRow[] => {
    const out: DayRow[] = [];
    for (let i = from; i >= to; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const date = localDay(d.getTime());
      const u = usageByDay.get(date);
      out.push({
        date,
        total: u ? totalTokens(u.tokens) : 0,
        cost: priced ? (u?.cost ?? 0) : null,
        sessions: sessionsByDay.get(date) ?? 0,
        agents: (u?.agents ?? [])
          .map((a) => ({ agent: a.agent, total: totalTokens(a.tokens), cost: priced ? a.cost : null }))
          .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.total - a.total),
      });
    }
    return out;
  };
  const byDay = series(span - 1, 0);
  const prevDays = opts.days === null ? [] : series(span * 2 - 1, span);

  const activeIn = (rows: DayRow[]) => {
    const dates = new Set(rows.map((r) => r.date));
    return sessions.filter((s) => s.daily.some((d) => dates.has(d.date))).length;
  };
  const sumCost = (rows: DayRow[]) => (priced ? rows.reduce((n, r) => n + (r.cost ?? 0), 0) : null);
  const period: PeriodStats = {
    days: span,
    activeDays: byDay.filter((r) => r.total > 0).length,
    cost: sumCost(byDay),
    total: byDay.reduce((n, r) => n + r.total, 0),
    sessions: activeIn(byDay),
    prevCost: opts.days === null ? null : sumCost(prevDays),
    prevTotal: prevDays.reduce((n, r) => n + r.total, 0),
    prevSessions: activeIn(prevDays),
    hasPrev: prevDays.some((r) => r.total > 0),
  };

  const prompt = totals.tokens.input + totals.tokens.cacheRead + totals.tokens.cacheWrite;

  return {
    source: usage.source,
    degraded: usage.degraded,
    pricing: usage.pricing,
    ccusageVersion: usage.ccusageVersion,
    versionWarning: usage.versionWarning,
    window: { days: opts.days, since, until: today },
    totals,
    unpricedModels: usage.unpricedModels,
    period,
    cacheHitRate: prompt > 0 ? totals.tokens.cacheRead / prompt : null,
    distribution: distribution(usage.sessions.map((u) => (priced ? (u.cost ?? 0) : totalTokens(u.tokens)))),
    byModel: [...models.values()].sort(byCostThenTokens((r) => r.model)),
    byAgent: [...agents.values()].sort(byCostThenTokens((r) => r.agent)),
    byProject: [...projects.values()].sort(byCostThenTokens((r) => r.key)),
    byBranch: [...branches.values()].sort(byCostThenTokens((r) => `${r.projectPath}\u0000${r.branch}`)),
    byTool: [...tools.entries()]
      .map(([tool, count]) => ({ tool, count }))
      .sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool)),
    byDay,
  };
}
