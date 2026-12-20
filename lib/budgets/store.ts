// Budgets on disk, and the status snapshot the CLI status line reads.
//   budgets.json        — the budgets themselves (edited in the app or by hand)
//   cache/status.json   — the latest evaluation, rewritten whenever one runs
// Both live in ${AGENTSESSIONS_HOME:-~/.agentsessions}. Nothing leaves the machine.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { configDir } from "@/lib/export/config";
import type { BudgetReport } from "./evaluate";
import { parseBudgets, type Budget } from "./types";

export const STATUS_VERSION = 1;

export async function loadBudgets(dir = configDir()): Promise<Budget[]> {
  try {
    return parseBudgets(JSON.parse(await fs.readFile(path.join(dir, "budgets.json"), "utf8")), randomUUID);
  } catch {
    return [];
  }
}

// Write to a temp file and rename, so a reader never sees half a file.
export async function writeAtomic(file: string, body: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, body, { mode: 0o600 });
  await fs.rename(tmp, file);
}

export async function saveBudgets(budgets: Budget[], dir = configDir()): Promise<void> {
  await writeAtomic(path.join(dir, "budgets.json"), JSON.stringify({ budgets }, null, 2) + "\n");
}

// The snapshot `agentsessions statusline` prints from (bin/statusline.js).
// Kept small and flat: it is read on every agent turn.
export type StatusSnapshot = {
  version: number;
  generatedAt: string;
  today: string;
  todaySpent: number | null;
  budgets: {
    label: string;
    scope: Budget["scope"];
    period: Budget["period"];
    amount: number;
    warnAt: number;
    spent: number | null;
    forecast: number | null;
    overOn: string | null;
    state: string;
  }[];
};

export function toSnapshot(report: BudgetReport): StatusSnapshot {
  return {
    version: STATUS_VERSION,
    generatedAt: report.generatedAt,
    today: report.today,
    todaySpent: report.todaySpent,
    budgets: report.statuses.map((s) => ({
      label: s.label,
      scope: s.budget.scope,
      period: s.budget.period,
      amount: s.budget.amount,
      warnAt: s.budget.warnAt,
      spent: s.spent,
      forecast: s.forecast,
      overOn: s.overOn,
      state: s.state,
    })),
  };
}

export async function writeStatusSnapshot(report: BudgetReport, dir = configDir()): Promise<void> {
  try {
    await writeAtomic(path.join(dir, "cache", "status.json"), JSON.stringify(toSnapshot(report)) + "\n");
  } catch {
    // The status line falls back to its last snapshot; the page still renders.
  }
}
