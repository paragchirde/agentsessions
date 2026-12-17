// The Plan page's numbers, from Claude Code's 5-hour windows (ccusage
// blocks). Pure: the caller passes the blocks, the plan and the clock.
import type { UsageBlock } from "@/lib/usage/types";
import { monthlyPrice, planInfo, PLANS, type PlanInfo, type PlanSettings } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type ActiveWindow = {
  start: string;
  end: string;
  cost: number;
  totalTokens: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  costPerHour: number | null;
  tokensPerMinute: number | null;
  projectedCost: number | null;
  projectedTokens: number | null;
  // Projected tokens against the busiest finished window. Anthropic doesn't
  // publish plan limits in tokens, so the user's own peak is the yardstick.
  shareOfPeak: number | null;
};

export type WindowRow = { start: string; end: string; cost: number; totalTokens: number; active: boolean };

export type PlanComparison = PlanInfo & { price: number | null; net: number | null };

export type PlanView = {
  settings: PlanSettings;
  plan: PlanInfo;
  price: number | null; // monthly
  active: ActiveWindow | null;
  peak: WindowRow | null; // busiest finished window, by tokens
  recent: WindowRow[]; // last 7 days, newest first
  month: {
    label: string; // e.g. "December 2026"
    windows: number;
    apiValue: number; // what this month's Claude Code usage costs at API prices
    projectedApiValue: number | null; // at this month's pace, by month end
    dayOfMonth: number;
    daysInMonth: number;
  };
  // Every flat plan against this month's API value: net > 0 means the plan
  // costs less than paying per token would have.
  comparison: PlanComparison[];
};

const row = (b: UsageBlock): WindowRow => ({
  start: b.start,
  end: b.end,
  cost: b.cost,
  totalTokens: b.totalTokens,
  active: b.active,
});

export function buildPlanView(blocks: UsageBlock[], settings: PlanSettings, now: Date): PlanView {
  const nowMs = now.getTime();
  const plan = planInfo(settings.plan);
  const price = monthlyPrice(settings);

  const finished = blocks.filter((b) => !b.active);
  const peakBlock = finished.reduce<UsageBlock | null>((p, b) => (!p || b.totalTokens > p.totalTokens ? b : p), null);

  const a = blocks.find((b) => b.active) ?? null;
  let active: ActiveWindow | null = null;
  if (a) {
    const startMs = Date.parse(a.start);
    const endMs = Date.parse(a.end);
    const projectedTokens = a.projection?.totalTokens ?? null;
    active = {
      start: a.start,
      end: a.end,
      cost: a.cost,
      totalTokens: a.totalTokens,
      elapsedMinutes: Math.max(0, Math.round((nowMs - startMs) / 60_000)),
      remainingMinutes: a.projection?.remainingMinutes ?? Math.max(0, Math.round((endMs - nowMs) / 60_000)),
      costPerHour: a.burn?.costPerHour ?? null,
      tokensPerMinute: a.burn?.tokensPerMinute ?? null,
      projectedCost: a.projection?.cost ?? null,
      projectedTokens,
      shareOfPeak:
        peakBlock && peakBlock.totalTokens > 0 ? (projectedTokens ?? a.totalTokens) / peakBlock.totalTokens : null,
    };
  }

  const recent = blocks
    .filter((b) => Date.parse(b.start) >= nowMs - 7 * DAY)
    .sort((x, y) => Date.parse(y.start) - Date.parse(x.start))
    .map(row);

  // The calendar month in local time, like budgets.
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const inMonth = blocks.filter((b) => Date.parse(b.start) >= monthStart);
  const apiValue = inMonth.reduce((n, b) => n + b.cost, 0);
  const daysElapsed = (nowMs - monthStart) / DAY;
  // A pace from less than a day says little; wait for one.
  const projectedApiValue = daysElapsed >= 1 ? (apiValue / daysElapsed) * daysInMonth : null;

  const comparison = PLANS.filter((p) => p.id !== "api" && (p.id !== "custom" || settings.customMonthly !== null)).map(
    (p): PlanComparison => {
      const planPrice = p.id === "custom" ? settings.customMonthly : p.monthly;
      return { ...p, price: planPrice, net: planPrice === null ? null : apiValue - planPrice };
    },
  );

  return {
    settings,
    plan,
    price,
    active,
    peak: peakBlock ? row(peakBlock) : null,
    recent,
    month: {
      label: now.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      windows: inMonth.length,
      apiValue,
      projectedApiValue,
      dayOfMonth: now.getDate(),
      daysInMonth,
    },
    comparison,
  };
}
