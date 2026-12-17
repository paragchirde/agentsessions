import { readFileSync } from "node:fs";
import path from "node:path";
import { claudeRoots, createClaudeAdapter } from "@/lib/agents/claude";
import { codexHome, createCodexAdapter } from "@/lib/agents/codex";
import { createOpenclawAdapter, openclawStateDir } from "@/lib/agents/openclaw";
import { createOpencodeAdapter, opencodeDbPath } from "@/lib/agents/opencode";
import type { AgentAdapter, AgentId, SessionSummary } from "@/lib/agents";
import { parseDailyReport, parseSessionReport, type CcusageClient } from "@/lib/usage/ccusage";

export const ROOT = path.resolve(__dirname, "..");
export const FIXTURE_HOME = path.join(ROOT, "fixtures", "home");
export const FIXTURE_ENV = {};

// Adapters wired to fixtures/home, as if it were the user's home directory.
export function fixtureAdapters(only?: AgentId[]): AgentAdapter[] {
  const all: AgentAdapter[] = [
    createClaudeAdapter(claudeRoots(FIXTURE_ENV, FIXTURE_HOME)),
    createCodexAdapter(codexHome(FIXTURE_ENV, FIXTURE_HOME)),
    createOpencodeAdapter(opencodeDbPath(FIXTURE_ENV, FIXTURE_HOME)),
    createOpenclawAdapter(openclawStateDir(FIXTURE_ENV, FIXTURE_HOME)),
  ];
  return only ? all.filter((a) => only.includes(a.id)) : all;
}

export function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(ROOT, "fixtures", "ccusage", name), "utf8"));
}

// Subset of `ccusage session --json` (v20.1.3) the tests rely on.
export type CcusageSessionRow = {
  agent: string;
  period: string; // session id (Claude) or path under sessions/ (Codex)
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
};

export function ccusageSessions(): CcusageSessionRow[] {
  return (readFixture("session.json") as { session: CcusageSessionRow[] }).session;
}

// A ccusage client that answers from the committed oracle files. A session
// report cut to a window needs its own oracle (see fixtures-oracle.mjs).
export function fixtureClient(): CcusageClient {
  return {
    sessions: async (since) => ({
      ok: true,
      data: parseSessionReport(readFixture(since ? `session-since-${since}.json` : "session.json")),
    }),
    daily: async () => ({ ok: true, data: parseDailyReport(readFixture("daily.json")) }),
    blocks: async () => ({ ok: true, data: [] }),
    version: async () => "20.1.3",
  };
}

// A ccusage client that always fails the same way.
export function failingClient(reason: "missing" | "timeout" = "missing"): CcusageClient {
  const fail = async () => ({ ok: false as const, reason, detail: `fake ${reason}` });
  return { sessions: fail, daily: fail, blocks: fail, version: async () => null };
}

// mtime and size change whenever the repo is checked out; drop them so
// snapshots only capture what the parser derives from file contents.
export function stable(s: SessionSummary) {
  const { modifiedAt, sizeBytes, ...rest } = s;
  void modifiedAt;
  void sizeBytes;
  return rest;
}

export function totalTokens(s: SessionSummary): number {
  const t = s.tokens;
  return t.input + t.output + t.cacheRead + t.cacheWrite;
}
