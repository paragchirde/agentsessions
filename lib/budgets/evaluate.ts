// Budget status: what each budget's scope has spent in its current period,
// where it's heading, and when it crosses the limit. Pure functions, no I/O.
//
// Spend per scope per day comes from the two accounting views ccusage gives:
// - everything and per-agent: ccusage's daily report, exact;
// - per project and per client: each session's cost since the start of the
//   history window, spread over the days it ran the way the usage export
//   does it (per model, weighted by each token type's relative price).
//   ccusage doesn't split a session's cost by day, so a single day's figure
//   is an estimate; the session totals still add up to ccusage's.
import type { SessionSummary } from "@/lib/agents/types";
import type { DayUsage, SessionUsage, UsageReport } from "@/lib/usage/types";
import { sessionCostKey } from "@/lib/usage/types";
import { COST_WEIGHT, daysFor } from "@/lib/export/usage-export";
import { localDay } from "@/lib/agents/parse-utils";
import { parseDay } from "@/lib/query/buckets";
import { addDays, dayRange, periodRange, scopeLabel, PERIOD_LABEL, type Budget, type BudgetScope } from "./types";

const FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;

// Weekday averages look back four full weeks.
export const HISTORY_DAYS = 28;

export type BudgetState = "ok" | "forecast" | "warn" | "over" | "unknown";

export type BudgetDay = {
  date: string;
  spent: number | null; // that day's spend; null for days still ahead
  cumulative: number | null; // period-to-date spend at the end of the day
  projected: number | null; // forecast cumulative, from today to the period's end
};

export type BudgetStatus = {
  budget: Budget;
  label: string; // "infra · Monthly"
  start: string;
  end: string;
  today: string;
  spent: number | null; // null when there are no prices (ccusage unavailable)
  todaySpent: number | null;
  forecast: number | null; // expected spend by the period's end
  overOn: string | null; // the day spend crossed, or is forecast to cross, the limit
  ratio: number | null; // spent / amount
  state: BudgetState;
  typicalToday: number | null; // average spend on this weekday over the last four weeks
  days: BudgetDay[];
  recent: { date: string; spent: number }[] | null; // daily budgets: the last RECENT_DAYS days, today last
};

// Daily budgets show how the limit compares with the last two weeks.
export const RECENT_DAYS = 14;

export type BudgetReport = {
  generatedAt: string;
  today: string;
  source: UsageReport["source"];
  degraded: UsageReport["degraded"];
  todaySpent: number | null; // everything, today
  statuses: BudgetStatus[];
};

// What the budget editor offers, with each scope's last-30-days spend so a
// limit can be set from real numbers.
export type ScopeOption = { scope: BudgetScope; label: string; detail?: string; last30: number | null };
export type BudgetOptions = {
  all: ScopeOption;
  agents: ScopeOption[];
  projects: ScopeOption[];
  clients: ScopeOption[];
};

export type BudgetData = {
  today: string;
  priced: boolean; // false when the usage source has no prices
  days: DayUsage[]; // ccusage daily report, from historyStart(today)
  usage: SessionUsage[]; // per-session cost since historyStart(today)
  sessions: SessionSummary[]; // metadata: project path and per-day tokens
  clientOf: (projectPath: string) => string | null;
};

// The earliest day any status needs: this month, this week and the four
// weeks before today.
export function historyStart(today: string): string {
  const candidates = [
    periodRange("month", today).start,
    periodRange("week", today).start,
    addDays(today, -HISTORY_DAYS),
  ];
  return candidates.sort()[0];
}

type Indexed = { meta: SessionSummary | null; agent: string; perDay: Map<string, number> };

export type BudgetIndex = {
  data: BudgetData;
  start: string;
  sessions: Indexed[];
  allDays: Map<string, number>;
  agentDays: Map<string, Map<string, number>>;
};

export function indexBudgetData(data: BudgetData): BudgetIndex {
  const start = historyStart(data.today);
  const metaByKey = new Map(data.sessions.map((s) => [sessionCostKey(s), s]));

  const sessions: Indexed[] = data.usage.map((u) => {
    const meta = metaByKey.get(sessionCostKey(u)) ?? null;
    const perDay = new Map<string, number>();
    const add = (date: string, v: number) => perDay.set(date, (perDay.get(date) ?? 0) + v);
    for (const m of u.models) {
      if (!m.cost) continue;
      const days = daysFor(meta ?? undefined, m.model, u.lastActivity).filter((d) => d.date >= start);
      const weights = days.map((d) => FIELDS.reduce((n, f) => n + d.tokens[f] * COST_WEIGHT[f], 0));
      const sum = weights.reduce((a, b) => a + b, 0);
      if (sum > 0) {
        days.forEach((d, i) => add(d.date, (m.cost! * weights[i]) / sum));
      } else {
        const day = u.lastActivity ? localDay(u.lastActivity) : "";
        add(day && day >= start ? day : data.today, m.cost);
      }
    }
    return { meta, agent: u.agent, perDay };
  });

  const allDays = new Map<string, number>();
  const agentDays = new Map<string, Map<string, number>>();
  for (const d of data.days) {
    if (d.date < start) continue;
    allDays.set(d.date, d.cost ?? 0);
    for (const a of d.agents) {
      let m = agentDays.get(a.agent);
      if (!m) agentDays.set(a.agent, (m = new Map()));
      m.set(d.date, (m.get(d.date) ?? 0) + (a.cost ?? 0));
    }
  }
  return { data, start, sessions, allDays, agentDays };
}

function inProject(projectPath: string, root: string): boolean {
  const r = root.replace(/[\\/]+$/, "");
  return projectPath === r || projectPath.startsWith(r + "/") || projectPath.startsWith(r + "\\");
}

// Spend per day for one scope over the history window.
export function scopeSeries(scope: BudgetScope, idx: BudgetIndex): Map<string, number> {
  if (scope.kind === "all") return idx.allDays;
  if (scope.kind === "agent") return idx.agentDays.get(scope.agent) ?? new Map();
  const out = new Map<string, number>();
  for (const s of idx.sessions) {
    if (!s.meta) continue;
    // A project budget covers sessions whose folder is under its path, and
    // sessions grouped under it from a worktree that lives elsewhere.
    const hit =
      scope.kind === "project"
        ? inProject(s.meta.projectPath, scope.path) || inProject(s.meta.projectRoot, scope.path)
        : idx.data.clientOf(s.meta.projectPath) === scope.name;
    if (!hit) continue;
    for (const [date, cost] of s.perDay) out.set(date, (out.get(date) ?? 0) + cost);
  }
  return out;
}

const mondayIndex = (iso: string) => (parseDay(iso).getDay() + 6) % 7;

// Average spend for each weekday (Monday first) over the four weeks before
// today, counted from the first day with any spend so a newcomer's quiet
// weeks don't drag the average down. A weekday not seen yet gets the overall
// daily mean. null when there's no spend in the window at all.
function weekdayAverages(series: Map<string, number>, today: string): number[] | null {
  let first: string | null = null;
  for (let k = HISTORY_DAYS; k >= 1 && !first; k--) {
    const date = addDays(today, -k);
    if ((series.get(date) ?? 0) > 0) first = date;
  }
  if (!first) return null;
  const sum = [0, 0, 0, 0, 0, 0, 0];
  const count = [0, 0, 0, 0, 0, 0, 0];
  let total = 0;
  let days = 0;
  for (let date = first; date < today; date = addDays(date, 1)) {
    const v = series.get(date) ?? 0;
    sum[mondayIndex(date)] += v;
    count[mondayIndex(date)]++;
    total += v;
    days++;
  }
  return sum.map((s, i) => (count[i] ? s / count[i] : total / days));
}

export function evaluateBudget(budget: Budget, series: Map<string, number>, today: string, priced: boolean): BudgetStatus {
  const { start, end } = periodRange(budget.period, today);
  const label = `${scopeLabel(budget.scope)} · ${PERIOD_LABEL[budget.period].adj}`;
  const dates = dayRange(start, end);

  if (!priced) {
    return {
      budget, label, start, end, today,
      spent: null, todaySpent: null, forecast: null, overOn: null, ratio: null,
      state: "unknown", typicalToday: null,
      days: dates.map((date) => ({ date, spent: null, cumulative: null, projected: null })),
      recent: null,
    };
  }

  const avg = weekdayAverages(series, today);
  let spent = 0;
  for (const d of dates) if (d <= today) spent += series.get(d) ?? 0;
  const todaySpent = series.get(today) ?? 0;
  const elapsed = dates.filter((d) => d <= today).length;

  // Expected spend for a day still ahead: that weekday's recent average, or
  // this period's pace so far when there's no history to go on.
  const expected = (date: string) => (avg ? avg[mondayIndex(date)] : spent / elapsed);

  const days: BudgetDay[] = [];
  let cumulative = 0;
  let projected = 0;
  let overOn: string | null = null;
  for (const date of dates) {
    if (date < today) {
      const v = series.get(date) ?? 0;
      cumulative += v;
      days.push({ date, spent: v, cumulative, projected: null });
      if (!overOn && cumulative >= budget.amount) overOn = date;
    } else if (date === today) {
      cumulative += todaySpent;
      projected = cumulative + Math.max(0, expected(date) - todaySpent);
      days.push({ date, spent: todaySpent, cumulative, projected });
      if (!overOn && cumulative >= budget.amount) overOn = date;
      if (!overOn && projected >= budget.amount) overOn = date;
    } else {
      projected += expected(date);
      days.push({ date, spent: null, cumulative: null, projected });
      if (!overOn && projected >= budget.amount) overOn = date;
    }
  }

  const forecast = Math.max(projected, spent);
  const ratio = spent / budget.amount;
  const state: BudgetState =
    spent >= budget.amount
      ? "over"
      : ratio * 100 >= budget.warnAt
        ? "warn"
        : forecast > budget.amount
          ? "forecast"
          : "ok";

  return {
    budget, label, start, end, today,
    spent, todaySpent, forecast,
    overOn: forecast >= budget.amount ? overOn : null,
    ratio, state,
    typicalToday: avg ? avg[mondayIndex(today)] : null,
    days,
    recent:
      budget.period === "day"
        ? dayRange(addDays(today, -(RECENT_DAYS - 1)), today).map((date) => ({ date, spent: series.get(date) ?? 0 }))
        : null,
  };
}

export function evaluateBudgets(budgets: Budget[], idx: BudgetIndex): BudgetStatus[] {
  return budgets.map((b) => evaluateBudget(b, scopeSeries(b.scope, idx), idx.data.today, idx.data.priced));
}

function last30(series: Map<string, number>, today: string, priced: boolean): number | null {
  if (!priced) return null;
  let sum = 0;
  for (let k = 0; k < 30; k++) sum += series.get(addDays(today, -k)) ?? 0;
  return sum;
}

// Every scope a budget can be set on, busiest first.
export function budgetOptions(idx: BudgetIndex, clientNames: string[]): BudgetOptions {
  const { today, priced } = idx.data;
  const option = (scope: BudgetScope, detail?: string): ScopeOption => ({
    scope,
    label: scopeLabel(scope),
    detail,
    last30: last30(scopeSeries(scope, idx), today, priced),
  });
  const byLast30 = (a: ScopeOption, b: ScopeOption) => (b.last30 ?? 0) - (a.last30 ?? 0) || a.label.localeCompare(b.label);

  const agents = new Set<string>([...idx.agentDays.keys(), ...idx.data.sessions.map((s) => s.agent)]);
  const projects = new Map<string, SessionSummary>();
  for (const s of idx.data.sessions) {
    const seen = projects.get(s.projectRoot);
    if (!seen || s.modifiedAt > seen.modifiedAt) projects.set(s.projectRoot, s);
  }

  return {
    all: option({ kind: "all" }),
    agents: [...agents].map((agent) => option({ kind: "agent", agent })).sort(byLast30),
    projects: [...projects.values()]
      .map((s) => option({ kind: "project", path: s.projectRoot, name: s.projectName }, s.projectRoot))
      .sort(byLast30),
    clients: clientNames.map((name) => option({ kind: "client", name })).sort(byLast30),
  };
}
