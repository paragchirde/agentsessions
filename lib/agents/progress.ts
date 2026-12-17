import type { AgentId } from "./types";

// How far each agent's session scan has got, so the first page load can show
// "Reading Codex logs… 412 of 1,368" instead of a bare skeleton. Later loads
// hit the per-file caches and finish before anyone sees a number.

export type ScanProgress = {
  agent: AgentId;
  total: number; // files the scan will read
  done: number; // files read (or served from cache) so far
  running: boolean;
  startedAt: number; // ms epoch
};

// Kept on globalThis: the page and the API route that reports progress can
// be bundled separately, and both must see the same scans.
const KEY = Symbol.for("agentsessions.scanProgress");
type Store = Map<AgentId, ScanProgress>;
const store = ((globalThis as Record<symbol, unknown>)[KEY] ??= new Map()) as Store;

// The newest scan of an agent is the one reported; an overlapping older scan
// keeps counting on its own record.
export function trackScan(agent: AgentId, total: number) {
  const scan: ScanProgress = { agent, total, done: 0, running: true, startedAt: Date.now() };
  store.set(agent, scan);
  return {
    tick() {
      scan.done = Math.min(scan.total, scan.done + 1);
    },
    end() {
      scan.done = scan.total;
      scan.running = false;
    },
  };
}

export function scanProgress(): ScanProgress[] {
  return [...store.values()].map((s) => ({ ...s }));
}
