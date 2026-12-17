// The accounting plane's data model: tokens and cost per session and per day,
// from ccusage when available, otherwise from our own parsers (no cost).
// Client-safe: no node imports.
import type { TokenStats } from "@/lib/agents/types";

export type UsageSource = "ccusage" | "local";

// Why ccusage couldn't be used, when the report fell back to local parsing.
export type CcusageFailure = "missing" | "timeout" | "exit" | "bad-json" | "bad-shape";

export type ModelUsage = {
  model: string;
  tokens: TokenStats;
  cost: number | null; // null = no price known for this model
};

export type SessionUsage = {
  agent: string; // ccusage agent id (may have no adapter yet)
  usageKey: string; // ccusage "period" for session reports
  lastActivity: string | null;
  tokens: TokenStats;
  cost: number | null; // priced models only; null when the source has no prices
  models: ModelUsage[];
};

// How a session's usage is keyed across the two planes (ccusage's agent id
// and its own session key).
export const sessionCostKey = (s: { agent: string; usageKey: string }) => `${s.agent}:${s.usageKey}`;

export type AgentDayUsage = {
  agent: string;
  tokens: TokenStats;
  cost: number | null;
};

export type DayUsage = {
  date: string; // YYYY-MM-DD, local time
  tokens: TokenStats;
  cost: number | null;
  agents: AgentDayUsage[];
};

export type UsageReport = {
  source: UsageSource;
  degraded: { reason: CcusageFailure; detail: string } | null;
  pricing: "offline" | "online" | null; // null when there is no cost data at all
  ccusageVersion: string | null;
  versionWarning: string | null; // installed ccusage differs from the pinned one
  sessions: SessionUsage[];
  days: DayUsage[];
  unpricedModels: string[];
};

export function totalTokens(t: TokenStats): number {
  return t.input + t.output + t.cacheRead + t.cacheWrite;
}

// USD per 1,000,000 tokens, as ccusage prices them (see lib/usage/pricing.ts).
export type ModelPrice = { input: number; output: number; cacheRead: number; cacheWrite: number };

// Rough cost of sending `tokens` of context to a model once. A cold start
// pays the cache-write rate where the model caches prompts (else plain
// input); a warm turn pays the cache-read rate.
export function contextCost(tokens: number, price: ModelPrice, warm: boolean): number {
  const perMillion = warm ? price.cacheRead : price.cacheWrite || price.input;
  return (tokens / 1_000_000) * perMillion;
}

// One of Claude's 5-hour usage windows ("billing block"), from
// `ccusage blocks`. Claude Code only: ccusage builds blocks from its logs.
export type UsageBlock = {
  start: string; // ISO; ccusage floors it to the hour
  end: string; // start + 5 hours
  lastActivity: string | null;
  active: boolean;
  cost: number; // at API prices
  tokens: TokenStats;
  totalTokens: number;
  models: string[];
  // Only on the active window.
  burn: { costPerHour: number; tokensPerMinute: number } | null;
  projection: { cost: number; totalTokens: number; remainingMinutes: number } | null;
};
