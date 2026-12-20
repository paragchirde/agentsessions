import type { Metadata } from "next";
import { detectAgents } from "@/lib/agents/detect";
import { isAgentId } from "@/lib/agents/types";
import { MODELS } from "@/lib/models";
import { getSessionCosts, listProjectGroups } from "@/lib/sessions";
import { modelPrices } from "@/lib/usage/pricing";
import { SessionBrowser } from "./session-browser";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sessions" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// The list and the moment it was read: relative times ("2d ago") are
// printed against this, so the server and the browser agree.
async function readSessions() {
  const groups = await listProjectGroups();
  return { groups, readAt: Date.now() };
}

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Not awaited: costs stream in once ccusage finishes, after the list shows.
  const costs = getSessionCosts();
  const [sp, { groups, readAt }, agents] = await Promise.all([searchParams, readSessions(), detectAgents()]);
  // Prices for the resume cost estimate: every registry model plus whatever
  // the sessions actually ran on.
  const prices = await modelPrices([
    ...MODELS.flatMap((m) => m.usageIds),
    ...groups.flatMap((g) => g.sessions.map((s) => s.primaryModel ?? "")),
  ]);
  const agent = one(sp.agent);

  return (
    <SessionBrowser
      groups={groups}
      agents={agents}
      prices={prices}
      costs={costs}
      now={readAt}
      initial={{
        project: one(sp.project) ?? null,
        agent: agent && isAgentId(agent) ? agent : null,
        q: one(sp.q) ?? "",
        s: one(sp.s) ?? null,
        sort: one(sp.sort) === "cost" ? "cost" : "recent",
      }}
    />
  );
}
