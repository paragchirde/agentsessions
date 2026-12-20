// Budgets: parsing budgets.json, calendar periods, spend per scope, the
// forecast, and the status line printed from the snapshot.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@/lib/agents/types";
import { evaluateBudget, historyStart, indexBudgetData, scopeSeries, type BudgetData } from "@/lib/budgets/evaluate";
import { toSnapshot } from "@/lib/budgets/store";
import { addDays, dayRange, parseBudgets, periodRange, type Budget } from "@/lib/budgets/types";
import type { DayUsage, SessionUsage } from "@/lib/usage/types";

const require = createRequire(import.meta.url);
const statusline = require("../bin/statusline.js") as {
  format: (snapshot: unknown, input: unknown, now: number, opts?: { color?: boolean }) => string;
  money: (n: number | null) => string;
};

let n = 0;
const newId = () => `gen-${++n}`;
const tokens = (total: number) => ({ input: total, output: 0, cacheRead: 0, cacheWrite: 0 });
const budget = (over: Partial<Budget>): Budget => ({
  id: "b",
  scope: { kind: "all" },
  period: "month",
  amount: 100,
  warnAt: 80,
  ...over,
});

// A series with `perDay` on every day of the four weeks before `today`,
// and `todays` on today.
function steady(today: string, perDay: number, todays = 0): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of dayRange(addDays(today, -40), addDays(today, -1))) m.set(d, perDay);
  m.set(today, todays);
  return m;
}

describe("parseBudgets", () => {
  it("keeps valid budgets, fills ids, clamps the warning level and drops the rest", () => {
    const parsed = parseBudgets(
      {
        budgets: [
          { scope: { kind: "all" }, period: "month", amount: 100 },
          { id: "p", scope: { kind: "project", path: "/code/infra/" }, period: "week", amount: 25.555, warnAt: 150 },
          { id: "p", scope: { kind: "all" }, period: "day", amount: 5 }, // duplicate id
          { scope: { kind: "agent" }, period: "month", amount: 10 }, // no agent
          { scope: { kind: "all" }, period: "year", amount: 10 },
          { scope: { kind: "all" }, period: "month", amount: -1 },
        ],
      },
      newId,
    );
    expect(parsed).toEqual([
      { id: expect.stringMatching(/^gen-/), scope: { kind: "all" }, period: "month", amount: 100, warnAt: 80 },
      { id: "p", scope: { kind: "project", path: "/code/infra/", name: "infra" }, period: "week", amount: 25.56, warnAt: 100 },
    ]);
    expect(parseBudgets("nonsense", newId)).toEqual([]);
  });
});

describe("periods", () => {
  it("uses calendar months and Monday-to-Sunday weeks", () => {
    expect(periodRange("month", "2026-02-11")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(periodRange("week", "2026-12-13")).toEqual({ start: "2026-12-07", end: "2026-12-13" }); // a Sunday
    expect(periodRange("week", "2026-12-14")).toEqual({ start: "2026-12-14", end: "2026-12-20" }); // a Monday
    expect(periodRange("day", "2026-12-14")).toEqual({ start: "2026-12-14", end: "2026-12-14" });
  });

  it("reads history from the earliest day any period or the forecast needs", () => {
    expect(historyStart("2026-12-15")).toBe("2026-11-17"); // four weeks back beats Dec 1
    expect(historyStart("2026-12-31")).toBe("2026-12-01");
  });
});

describe("evaluateBudget", () => {
  const today = "2026-12-15"; // a Tuesday; 17 days left in the month including today

  it("adds up the period so far and forecasts the rest from recent days", () => {
    const s = evaluateBudget(budget({ amount: 100 }), steady(today, 2, 0.5), today, true);
    expect(s.spent).toBeCloseTo(14 * 2 + 0.5, 9);
    // today tops up to a typical day, then 16 more typical days
    expect(s.forecast).toBeCloseTo(14 * 2 + 2 + 16 * 2, 9);
    expect(s.state).toBe("ok");
    expect(s.overOn).toBeNull();
    expect(s.days).toHaveLength(31);
    expect(s.days[13]).toMatchObject({ date: "2026-12-14", spent: 2, cumulative: 28, projected: null });
    expect(s.days[30]).toMatchObject({ date: "2026-12-31", spent: null, cumulative: null });
  });

  it("flags a forecast over the limit with the day it runs out", () => {
    const s = evaluateBudget(budget({ amount: 50 }), steady(today, 2, 0), today, true);
    expect(s.state).toBe("forecast");
    // 28 by yesterday; 30 after today; 50 on the 10th day after that
    expect(s.overOn).toBe("2026-12-25");
  });

  it("warns past the warning level and reports when spend crossed the limit", () => {
    expect(evaluateBudget(budget({ amount: 34, warnAt: 80 }), steady(today, 2, 0), today, true).state).toBe("warn");
    const over = evaluateBudget(budget({ amount: 20 }), steady(today, 2, 0), today, true);
    expect(over.state).toBe("over");
    expect(over.overOn).toBe("2026-12-10");
  });

  it("averages only from the first day with spend", () => {
    const series = new Map([["2026-12-14", 10], [today, 0]]);
    const s = evaluateBudget(budget({ period: "week", amount: 100 }), series, today, true);
    // one day of history: 10 a day for the rest of today and the five days after
    expect(s.forecast).toBeCloseTo(10 + 10 + 5 * 10, 9);
    expect(s.typicalToday).toBe(10);
  });

  it("uses the period's own pace when there is no history", () => {
    const series = new Map([[today, 6]]);
    const s = evaluateBudget(budget({ period: "week", amount: 100 }), series, today, true);
    // 6 over Mon and Tue → 3 a day for the five days after today
    expect(s.forecast).toBeCloseTo(6 + 5 * 3, 9);
    expect(s.typicalToday).toBeNull();
  });

  it("gives daily budgets the last two weeks, today last", () => {
    const s = evaluateBudget(budget({ period: "day", amount: 5 }), steady(today, 2, 1), today, true);
    expect(s.recent).toHaveLength(14);
    expect(s.recent?.[0]).toEqual({ date: "2026-12-02", spent: 2 });
    expect(s.recent?.[13]).toEqual({ date: today, spent: 1 });
    expect(s.typicalToday).toBe(2);
    expect(evaluateBudget(budget({}), steady(today, 2), today, true).recent).toBeNull();
  });

  it("knows nothing without prices", () => {
    const s = evaluateBudget(budget({}), steady(today, 2), today, false);
    expect(s).toMatchObject({ state: "unknown", spent: null, forecast: null, ratio: null });
  });
});

describe("spend per scope", () => {
  const today = "2026-12-15";
  const session = (over: Partial<SessionSummary>): SessionSummary =>
    ({
      agent: "claude",
      id: "s",
      usageKey: "s",
      projectPath: "/code/infra",
      projectName: "infra",
      daily: [],
      modifiedAt: 0,
      ...over,
      projectRoot: over.projectRoot ?? over.projectPath ?? "/code/infra",
    }) as SessionSummary;
  const usage = (over: Partial<SessionUsage>): SessionUsage => ({
    agent: "claude",
    usageKey: "s",
    lastActivity: null,
    tokens: tokens(0),
    cost: 0,
    models: [],
    ...over,
  });
  const day = (date: string, cost: number, agents: [string, number][]): DayUsage => ({
    date,
    tokens: tokens(0),
    cost,
    agents: agents.map(([agent, c]) => ({ agent, tokens: tokens(0), cost: c })),
  });

  const data: BudgetData = {
    today,
    priced: true,
    days: [day("2026-12-14", 9, [["claude", 6], ["codex", 3]]), day(today, 4, [["claude", 4]])],
    usage: [
      usage({ usageKey: "a", cost: 6, models: [{ model: "m", tokens: tokens(300), cost: 6 }] }),
      usage({ usageKey: "b", cost: 2, lastActivity: "2026-12-15T10:00:00Z", models: [{ model: "m", tokens: tokens(0), cost: 2 }] }),
      usage({ agent: "codex", usageKey: "c", cost: 3, models: [{ model: "m", tokens: tokens(5), cost: 3 }] }),
      usage({ usageKey: "d", cost: 1, lastActivity: "2026-12-15T11:00:00Z", models: [{ model: "m", tokens: tokens(0), cost: 1 }] }),
    ],
    sessions: [
      session({
        usageKey: "a",
        daily: [
          { date: "2026-12-14", model: "m", tokens: tokens(100) },
          { date: today, model: "m", tokens: tokens(200) },
          { date: "2026-10-01", model: "m", tokens: tokens(999) }, // before the window
        ],
      }),
      session({ usageKey: "b", projectPath: "/code/infra/worktrees/x" }),
      session({ agent: "codex", usageKey: "c", projectPath: "/code/web", daily: [{ date: "2026-12-14", model: "m", tokens: tokens(5) }] }),
      // a linked git worktree outside the repo's folder, grouped under the repo
      session({ usageKey: "d", projectPath: "/code/infra-hotfix", projectRoot: "/code/infra" }),
    ],
    clientOf: (p) => (p.startsWith("/code/web") ? "Acme" : null),
  };
  const idx = indexBudgetData(data);

  it("takes everything and per-agent spend from the daily report", () => {
    expect(Object.fromEntries(scopeSeries({ kind: "all" }, idx))).toEqual({ "2026-12-14": 9, [today]: 4 });
    expect(Object.fromEntries(scopeSeries({ kind: "agent", agent: "codex" }, idx))).toEqual({ "2026-12-14": 3 });
  });

  it("spreads each session's cost over its days, including sub-folders and worktrees of a project", () => {
    const infra = scopeSeries({ kind: "project", path: "/code/infra", name: "infra" }, idx);
    // a: 6 split 1:2; b and d: no per-day tokens, so on their last active day
    expect(infra.get("2026-12-14")).toBeCloseTo(2, 9);
    expect(infra.get(today)).toBeCloseTo(4 + 2 + 1, 9);
    expect(Object.fromEntries(scopeSeries({ kind: "client", name: "Acme" }, idx))).toEqual({ "2026-12-14": 3 });
  });
});

describe("statusline", () => {
  const now = Date.parse("2026-12-15T12:00:00");
  const today = "2026-12-15";
  const snapshot = (budgets: Budget[], series: Map<string, number>) =>
    toSnapshot({
      generatedAt: new Date(now - 60_000).toISOString(),
      today,
      source: "ccusage",
      degraded: null,
      todaySpent: 4.1,
      statuses: budgets.map((b) => evaluateBudget(b, series, today, true)),
    });

  const infra = budget({ id: "i", scope: { kind: "project", path: "/code/infra", name: "infra" }, amount: 200 });
  const web = budget({ id: "w", scope: { kind: "project", path: "/code/web", name: "web" }, amount: 200 });
  const all = budget({ id: "a", amount: 50 });

  it("shows the session, today, this project's budget and the most pressing other one", () => {
    const line = statusline.format(
      snapshot([web, all, infra], steady(today, 2, 0)),
      { cwd: "/code/infra/api", cost: { total_cost_usd: 1.234 } },
      now,
      { color: false },
    );
    expect(line).toBe("session $1.23 · today $4.10 · infra 14% of $200/mo · All agents 56% of $50/mo → $62");
  });

  it("colors budgets by state and notes a snapshot from an earlier day", () => {
    const old = { ...snapshot([all], steady(today, 2, 0)), today: "2026-12-14", generatedAt: new Date(now - 26 * 3600_000).toISOString() };
    const line = statusline.format(old, null, now, { color: true });
    expect(line).toContain("\x1b[33mAll agents 56% of $50/mo → $62\x1b[0m");
    expect(line).not.toContain("today");
    expect(line).toContain("(as of 26h ago)");
  });

  it("says so before the first snapshot exists", () => {
    expect(statusline.format(null, null, now, { color: false })).toBe("budgets: first check running…");
  });

  it("formats money compactly", () => {
    expect([0, 0.004, 4.1, 5, 61.2, 1234].map(statusline.money)).toEqual(["$0", "<$0.01", "$4.10", "$5", "$61", "$1,234"]);
  });
});
