// The Plan page's numbers, from Claude Code's 5-hour windows (ccusage
// blocks). Pure: the caller passes the blocks, the plan and the clock.
import type { UsageBlock } from "@/lib/usage/types";
import { monthlyPrice, planInfo, PLANS, type PlanInfo, type PlanSettings } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ccusage's burn rate runs from a window's first message to its latest, so a
// few minutes in, one burst projects to many times what the window will use.
// Rates and projections wait for this much activity.
export const MIN_ACTIVE_MINUTES = 30;

// The busiest window is looked for over this many days.
export const PEAK_DAYS = 30;

// The earliest day the Plan page needs from ccusage: the busiest-window range,
// which always reaches back to the start of the month.
export function blocksSince(now: Date): Date {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const peakStart = new Date(now.getTime() - PEAK_DAYS * DAY);
  return peakStart < monthStart ? peakStart : monthStart;
}

export type ActiveWindow = {
  start: string;
  end: string;
  cost: number;
  totalTokens: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  // Minutes from the window's first message to its latest, from the burn
  // rate. Below MIN_ACTIVE_MINUTES the rate and projection are null.
  activeMinutes: number | null;
  settled: boolean;
  costPerHour: number | null;
  tokensPerMinute: number | null;
  projectedCost: number | null;
  projectedTokens: number | null;
  // Projected tokens (tokens so far, until the window has settled) against
  // the busiest finished window. Anthropic doesn't publish plan limits in
  // tokens, so the user's own peak is the yardstick.
  shareOfPeak: number | null;
};

export type WindowRow = { start: string; end: string; cost: number; totalTokens: number; active: boolean };

// net: what paying per token would cost minus the plan's price, on the
// month's basis (see PlanView.month.basis). > 0 means the plan is cheaper.
export type PlanComparison = PlanInfo & { price: number | null; net: number | null };

export type PlanView = {
  settings: PlanSettings;
  plan: PlanInfo;
  price: number | null; // monthly
  active: ActiveWindow | null;
  peak: WindowRow | null; // busiest finished window in the last PEAK_DAYS days, by tokens
  recent: WindowRow[]; // last 7 days, newest first
  month: {
    label: string; // e.g. "December 2026"
    windows: number;
    apiValue: number; // what this month's Claude Code usage costs at API prices
    projectedApiValue: number | null; // at this month's pace, by month end
    // Plans cost a whole month, so they're compared with the month-end pace
    // once there's a day to go on, and with spend so far before that.
    basis: "pace" | "so far";
    compared: number; // the API value on that basis
    dayOfMonth: number;
    daysInMonth: number;
  };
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

  const finished = blocks.filter((b) => !b.active && Date.parse(b.start) >= nowMs - PEAK_DAYS * DAY);
  const peakBlock = finished.reduce<UsageBlock | null>((p, b) => (!p || b.totalTokens > p.totalTokens ? b : p), null);

  const a = blocks.find((b) => b.active) ?? null;
  let active: ActiveWindow | null = null;
  if (a) {
    const startMs = Date.parse(a.start);
    const endMs = Date.parse(a.end);
    const activeMinutes =
      a.burn && a.burn.tokensPerMinute > 0 ? a.totalTokens / a.burn.tokensPerMinute : null;
    const settled = activeMinutes !== null && activeMinutes >= MIN_ACTIVE_MINUTES;
    const projectedTokens = settled ? (a.projection?.totalTokens ?? null) : null;
    active = {
      start: a.start,
      end: a.end,
      cost: a.cost,
      totalTokens: a.totalTokens,
      elapsedMinutes: Math.max(0, Math.round((nowMs - startMs) / 60_000)),
      remainingMinutes: a.projection?.remainingMinutes ?? Math.max(0, Math.round((endMs - nowMs) / 60_000)),
      activeMinutes,
      settled,
      costPerHour: settled ? (a.burn?.costPerHour ?? null) : null,
      tokensPerMinute: settled ? (a.burn?.tokensPerMinute ?? null) : null,
      projectedCost: settled ? (a.projection?.cost ?? null) : null,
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
  const compared = projectedApiValue ?? apiValue;

  const comparison = PLANS.filter((p) => p.id !== "api" && (p.id !== "custom" || settings.customMonthly !== null)).map(
    (p): PlanComparison => {
      const planPrice = p.id === "custom" ? settings.customMonthly : p.monthly;
      return { ...p, price: planPrice, net: planPrice === null ? null : compared - planPrice };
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
      basis: projectedApiValue === null ? "so far" : "pace",
      compared,
      dayOfMonth: now.getDate(),
      daysInMonth,
    },
    comparison,
  };
}
