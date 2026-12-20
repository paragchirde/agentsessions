// The chosen plan, in ${AGENTSESSIONS_HOME:-~/.agentsessions}/plan.json.
import { promises as fs } from "node:fs";
import path from "node:path";
import { writeAtomic } from "@/lib/budgets/store";
import { configDir } from "@/lib/export/config";
import { DEFAULT_PLAN, parsePlanSettings, type PlanSettings } from "./types";

export async function loadPlan(dir = configDir()): Promise<PlanSettings> {
  try {
    return parsePlanSettings(JSON.parse(await fs.readFile(path.join(dir, "plan.json"), "utf8")));
  } catch {
    return DEFAULT_PLAN;
  }
}

export async function savePlan(settings: PlanSettings, dir = configDir()): Promise<void> {
  await writeAtomic(path.join(dir, "plan.json"), JSON.stringify(settings, null, 2) + "\n");
}
