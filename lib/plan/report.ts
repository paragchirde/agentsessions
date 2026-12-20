// Server side of the Plan page: the saved plan plus ccusage's windows.
import { defaultCcusageClient, type CcusageClient } from "@/lib/usage/ccusage";
import { configDir } from "@/lib/export/config";
import { isoDay } from "@/lib/query/buckets";
import { blocksSince, buildPlanView, type PlanView } from "./evaluate";
import { loadPlan } from "./store";

export type PlanReport = { view: PlanView; degraded: { reason: string; detail: string } | null };

export async function getPlanReport(
  { client = defaultCcusageClient(), dir = configDir(), now = new Date() }: { client?: CcusageClient; dir?: string; now?: Date } = {},
): Promise<PlanReport> {
  const [settings, blocks] = await Promise.all([loadPlan(dir), client.blocks(isoDay(blocksSince(now)))]);
  return {
    view: buildPlanView(blocks.ok ? blocks.data : [], settings, now),
    degraded: blocks.ok ? null : { reason: blocks.reason, detail: blocks.detail },
  };
}
