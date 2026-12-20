"use client";

import Link from "next/link";
import type { DetectedAgent } from "@/lib/agents/detect";
import { formatNumber } from "@/lib/format";
import { useHydrated, useStoredJSON } from "@/lib/profile-store";
import { agentColor } from "./components/agent-colors";
import { LockIcon } from "./components/icons";
import { TABS } from "./components/site-nav";
import { buttonClass, Swatch } from "./components/ui";
import { Dialog } from "./components/ui-client";

// Set once the welcome has been dismissed, so it shows on the first visit only.
const K_WELCOMED = "agentsessions:welcomed";

// What each page is for. A tab with no entry here is listed without one.
const TAB_BLURBS: Record<string, string> = {
  "/": "Every session from every agent. Search, filter by project and copy a command to resume.",
  "/analytics": "Spend and tokens by day, agent, model, project and branch.",
  "/budgets": "Spending limits with a forecast for the rest of each period.",
  "/plan": "Your subscription next to what your usage would cost at API prices.",
  "/launch": "Start a new Claude Code session on any model this machine can reach.",
};

const SUPPORT_NOTE: Record<DetectedAgent["support"], string> = {
  browse: "",
  "cost-only": "costs only, no session list yet",
  none: "no local history to read",
};

export function Welcome({ agents, sessionCounts }: { agents: DetectedAgent[]; sessionCounts: Record<string, number> }) {
  const hydrated = useHydrated();
  const [welcomed, setWelcomed] = useStoredJSON<boolean>(K_WELCOMED, false);
  const found = agents.filter((a) => a.detected);
  const total = Object.values(sessionCounts).reduce((n, c) => n + c, 0);
  const close = () => setWelcomed(true);

  return (
    <Dialog
      open={hydrated && !welcomed}
      onClose={close}
      title="Welcome to AgentSessions"
      footer={
        <button type="button" onClick={close} className={buttonClass("primary", "sm")}>
          Show my sessions
        </button>
      }
    >
      <div className="space-y-5 text-[13px] text-body">
        <p className="flex gap-2">
          <LockIcon size={14} className="mt-0.5 shrink-0 text-muted" />
          <span>
            Everything here is read from your coding agents&apos; own logs on this machine and served on 127.0.0.1.
            Nothing is uploaded.
          </span>
        </p>

        <section>
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-muted">
            Found {formatNumber(total)} {total === 1 ? "session" : "sessions"}
          </h3>
          {found.length ? (
            <ul className="divide-y divide-hairline-soft rounded-lg border border-hairline">
              {found.map((a) => {
                const count = sessionCounts[a.id] ?? 0;
                const note = SUPPORT_NOTE[a.support];
                return (
                  <li key={a.id} className="flex items-baseline gap-3 px-3 py-2">
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <Swatch color={agentColor(a.id)} className="h-2 w-2" />
                      <span className="shrink-0 font-medium text-ink">{a.label}</span>
                      <span className="truncate font-mono text-[11.5px] text-muted" title={a.location}>
                        {a.location}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-muted">
                      {note || `${formatNumber(count)} ${count === 1 ? "session" : "sessions"}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-muted">No coding agent history was found in the default locations.</p>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-muted">Where things are</h3>
          <ul className="space-y-1.5">
            {TABS.map((t) => (
              <li key={t.href} className="flex gap-2">
                <Link href={t.href} onClick={close} className="w-[72px] shrink-0 font-medium text-ink hover:underline">
                  {t.label}
                </Link>
                <span className="text-muted">{TAB_BLURBS[t.href] ?? ""}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Dialog>
  );
}
