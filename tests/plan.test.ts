// Plan awareness: parsing `ccusage blocks`, the Plan page's numbers, and the
// write routes' same-origin and body checks.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as putBudgets } from "@/app/api/budgets/route";
import { PUT as putPlan } from "@/app/api/plan/route";
import { isSameOrigin } from "@/lib/http/same-origin";
import { blocksSince, buildPlanView, MIN_ACTIVE_MINUTES } from "@/lib/plan/evaluate";
import { loadPlan } from "@/lib/plan/store";
import { DEFAULT_PLAN, monthlyPrice, parsePlanSettings, type PlanSettings } from "@/lib/plan/types";
import { parseBlocksReport } from "@/lib/usage/ccusage";
import type { UsageBlock } from "@/lib/usage/types";
import { readFixture } from "./helpers";

const HOUR = 3_600_000;
const tokens = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });
const block = (start: string, totalTokens: number, cost: number, over: Partial<UsageBlock> = {}): UsageBlock => ({
  start,
  end: new Date(Date.parse(start) + 5 * HOUR).toISOString(),
  lastActivity: null,
  active: false,
  cost,
  tokens: tokens(totalTokens),
  totalTokens,
  models: ["claude-opus-5-5"],
  burn: null,
  projection: null,
  ...over,
});
const plan = (p: Partial<PlanSettings> = {}): PlanSettings => ({ ...DEFAULT_PLAN, ...p });

describe("parseBlocksReport", () => {
  it("reads the oracle, dropping the idle gaps between windows", () => {
    const blocks = parseBlocksReport(readFixture("blocks.json"));
    expect(blocks).toHaveLength(5);
    expect(blocks[0]).toEqual({
      start: "2026-12-01T10:00:00.000Z",
      end: "2026-12-01T15:00:00.000Z",
      lastActivity: expect.any(String),
      active: false,
      cost: expect.closeTo(0.0058675, 9),
      tokens: { input: 435, output: 220, cacheRead: 4200, cacheWrite: 350 },
      totalTokens: 5205,
      models: expect.any(Array),
      burn: null,
      projection: null,
    });
  });

  it("keeps the active window's burn rate and projection", () => {
    // Shape of an active window from ccusage 20.1.3.
    const [b] = parseBlocksReport({
      blocks: [
        {
          id: "2026-12-20T05:00:00.000Z",
          startTime: "2026-12-20T05:00:00.000Z",
          endTime: "2026-12-20T10:00:00.000Z",
          actualEndTime: "2026-12-20T05:31:50.118Z",
          isActive: true,
          isGap: false,
          entries: 5,
          tokenCounts: { inputTokens: 12, outputTokens: 5347, cacheReadInputTokens: 462865, cacheCreationInputTokens: 92148 },
          totalTokens: 560372,
          costUSD: 0.936745,
          models: ["claude-opus-5-5"],
          burnRate: { costPerHour: 18.156, tokensPerMinute: 181023.07, tokensPerMinuteForIndicator: 1731.18 },
          projection: { totalCost: 82.04, totalTokens: 49074555, remainingMinutes: 268 },
        },
      ],
    });
    expect(b).toMatchObject({
      active: true,
      lastActivity: "2026-12-20T05:31:50.118Z",
      burn: { costPerHour: 18.156, tokensPerMinute: 181023.07 },
      projection: { cost: 82.04, totalTokens: 49074555, remainingMinutes: 268 },
    });
  });

  it("rejects a changed shape", () => {
    expect(() => parseBlocksReport({ blocks: [{ startTime: "x", endTime: "y", costUSD: 1, totalTokens: 1 }] })).toThrow(
      /tokenCounts/,
    );
    expect(() => parseBlocksReport([])).toThrow();
  });
});

describe("plan settings", () => {
  it("falls back to pay-per-token and keeps only a sensible custom price", () => {
    expect(parsePlanSettings("nonsense")).toEqual(DEFAULT_PLAN);
    expect(parsePlanSettings({ plan: "max5" })).toEqual({ plan: "max5", customMonthly: null });
    expect(parsePlanSettings({ plan: "custom", customMonthly: 149.999 })).toEqual({ plan: "custom", customMonthly: 150 });
    expect(parsePlanSettings({ plan: "custom", customMonthly: -5 }).customMonthly).toBeNull();
    expect(monthlyPrice({ plan: "max20", customMonthly: 5 })).toBe(200);
    expect(monthlyPrice({ plan: "api", customMonthly: null })).toBeNull();
  });
});

describe("buildPlanView", () => {
  const now = new Date("2026-12-20T12:00:00Z"); // day 20 of 31

  it("reaches back far enough for the busiest window and the whole month", () => {
    expect(blocksSince(now).toISOString()).toBe("2026-11-20T12:00:00.000Z");
    expect(blocksSince(new Date("2026-12-31T12:00:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("finds the busiest finished window in the last 30 days", () => {
    const view = buildPlanView(
      [
        block("2026-11-01T09:00:00Z", 9_000_000, 90), // more than 30 days ago
        block("2026-12-02T09:00:00Z", 2_000_000, 20),
        block("2026-12-19T09:00:00Z", 1_000_000, 10),
      ],
      plan(),
      now,
    );
    expect(view.peak?.totalTokens).toBe(2_000_000);
    expect(view.active).toBeNull();
    expect(view.recent.map((r) => r.start)).toEqual(["2026-12-19T09:00:00Z"]);
    expect(view.month).toMatchObject({ windows: 2, apiValue: 30, dayOfMonth: 20, daysInMonth: 31 });
  });

  const peak = block("2026-12-18T09:00:00Z", 10_000_000, 50);

  it("holds back rates and projections until the window has settled", () => {
    // ccusage's real numbers three minutes into a window
    const early = block("2026-12-20T10:00:00Z", 560_372, 0.94, {
      active: true,
      burn: { costPerHour: 18.16, tokensPerMinute: 181_023 },
      projection: { cost: 82.04, totalTokens: 49_074_555, remainingMinutes: 120 },
    });
    const a = buildPlanView([peak, early], plan(), now).active!;
    expect(a.activeMinutes).toBeCloseTo(3.1, 1);
    expect(a).toMatchObject({ settled: false, costPerHour: null, tokensPerMinute: null, projectedCost: null, projectedTokens: null });
    // measured on tokens so far, not the runaway projection
    expect(a.shareOfPeak).toBeCloseTo(0.056, 3);
  });

  it("projects once the window has enough activity", () => {
    const settled = block("2026-12-20T10:00:00Z", 6_000_000, 30, {
      active: true,
      burn: { costPerHour: 15, tokensPerMinute: 6_000_000 / (MIN_ACTIVE_MINUTES + 30) },
      projection: { cost: 60, totalTokens: 12_000_000, remainingMinutes: 120 },
    });
    const a = buildPlanView([peak, settled], plan(), now).active!;
    expect(a).toMatchObject({ settled: true, costPerHour: 15, projectedCost: 60, projectedTokens: 12_000_000 });
    expect(a.shareOfPeak).toBeCloseTo(1.2, 9);
  });

  it("compares flat plans with the month-end pace", () => {
    // $40 by noon on Dec 20: 19.5 days in, so $40 / 19.5 × 31 ≈ $63.59 by month end
    const view = buildPlanView([block("2026-12-05T09:00:00Z", 1, 40)], plan({ plan: "max5" }), now);
    expect(view.month.basis).toBe("pace");
    expect(view.month.compared).toBeCloseTo((40 / 19.5) * 31, 9);
    expect(view.price).toBe(100);
    const net = Object.fromEntries(view.comparison.map((p) => [p.id, p.net]));
    expect(Object.keys(net)).toEqual(["pro", "max5", "max20"]); // no custom price set
    expect(net.pro).toBeCloseTo(view.month.compared - 20, 9);
    expect(net.max20).toBeCloseTo(view.month.compared - 200, 9);
  });

  it("uses spend so far before the first full day, and includes a custom price", () => {
    const view = buildPlanView(
      [block("2026-12-01T02:00:00Z", 1, 7)],
      plan({ plan: "custom", customMonthly: 150 }),
      new Date("2026-12-01T12:00:00Z"),
    );
    expect(view.month).toMatchObject({ basis: "so far", compared: 7, projectedApiValue: null });
    expect(view.price).toBe(150);
    expect(view.comparison.at(-1)).toMatchObject({ id: "custom", price: 150, net: 7 - 150 });
  });
});

describe("write routes", () => {
  let home: string;
  const prev = process.env.AGENTSESSIONS_HOME;
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "agentsessions-plan-"));
    process.env.AGENTSESSIONS_HOME = home;
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.AGENTSESSIONS_HOME;
    else process.env.AGENTSESSIONS_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  });

  const put = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:3000${url}`, {
      method: "PUT",
      headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("accepts the app's own origin and requests without one", () => {
    const h = (origin?: string) => new Headers({ host: "localhost:3000", ...(origin ? { origin } : {}) });
    expect(isSameOrigin(h())).toBe(true);
    expect(isSameOrigin(h("http://localhost:3000"))).toBe(true);
    expect(isSameOrigin(h("http://evil.example"))).toBe(false);
    expect(isSameOrigin(h("null"))).toBe(false);
    expect(isSameOrigin(h("::not a url"))).toBe(false);
  });

  for (const [name, handler, url, body] of [
    ["plan", putPlan, "/api/plan", { plan: "max5" }],
    ["budgets", putBudgets, "/api/budgets", { budgets: [] }],
  ] as const) {
    it(`${name}: refuses other origins and non-JSON bodies`, async () => {
      for (const origin of ["http://evil.example", "null", "::not a url"]) {
        expect((await handler(put(url, body, { origin }))).status).toBe(403);
      }
      expect((await handler(put(url, body, { "content-type": "text/plain" }))).status).toBe(415);
      expect((await handler(put(url, "{not json"))).status).toBe(400);
    });
  }

  it("plan: saves a valid plan and refuses a custom plan without a price", async () => {
    expect((await putPlan(put("/api/plan", { plan: "custom" }))).status).toBe(400);
    const res = await putPlan(put("/api/plan", { plan: "max5" }, { origin: "http://localhost:3000" }));
    expect(res.status).toBe(200);
    expect(await loadPlan(home)).toEqual({ plan: "max5", customMonthly: null });
    expect(JSON.parse(readFileSync(path.join(home, "plan.json"), "utf8")).plan).toBe("max5");
  });
});
