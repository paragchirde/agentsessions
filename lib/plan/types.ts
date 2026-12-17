// Which Claude plan the user pays for, and the list prices the Plan page
// compares API-equivalent usage against. Client-safe.

export type PlanId = "api" | "pro" | "max5" | "max20" | "custom";

export type PlanInfo = {
  id: PlanId;
  label: string;
  monthly: number | null; // USD per month; null = pay per token
  note: string;
};

// US list prices for monthly billing. "Custom" covers annual billing, other
// currencies and team seats.
export const PLANS: PlanInfo[] = [
  { id: "api", label: "API (pay as you go)", monthly: null, note: "Billed per token at API prices" },
  { id: "pro", label: "Claude Pro", monthly: 20, note: "$20/month" },
  { id: "max5", label: "Claude Max 5x", monthly: 100, note: "$100/month" },
  { id: "max20", label: "Claude Max 20x", monthly: 200, note: "$200/month" },
  { id: "custom", label: "Custom price", monthly: null, note: "Your own monthly price" },
];

export type PlanSettings = { plan: PlanId; customMonthly: number | null };

export const DEFAULT_PLAN: PlanSettings = { plan: "api", customMonthly: null };

export function planInfo(id: PlanId): PlanInfo {
  return PLANS.find((p) => p.id === id) ?? PLANS[0];
}

// What the plan costs per month, or null when it is billed per token (or a
// custom plan has no price yet).
export function monthlyPrice(s: PlanSettings): number | null {
  return s.plan === "custom" ? s.customMonthly : planInfo(s.plan).monthly;
}

// Anything read from disk or a request body goes through here.
export function parsePlanSettings(v: unknown): PlanSettings {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const plan = PLANS.some((p) => p.id === o.plan) ? (o.plan as PlanId) : DEFAULT_PLAN.plan;
  const n = o.customMonthly;
  const customMonthly = typeof n === "number" && Number.isFinite(n) && n > 0 && n < 100_000 ? Math.round(n * 100) / 100 : null;
  return { plan, customMonthly };
}
