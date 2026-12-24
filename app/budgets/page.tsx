import type { Metadata } from "next";
import { getBudgetView } from "@/lib/budgets/report";
import { formatUSD } from "@/lib/format";
import { CopyButton } from "../components/ui-client";
import { buttonClass, cx, Notice, PageHeader, Panel } from "../components/ui";
import { BudgetsClient } from "./budgets-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Budgets" };

const STATUS_LINE = `"statusLine": {
  "type": "command",
  "command": "agentsessions statusline"
}`;

export default async function BudgetsPage() {
  const { budgets, report, options } = await getBudgetView();
  const priced = report.todaySpent !== null;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <PageHeader
        title="Budgets"
        description="Spending limits for everything, one agent, one project or one client, with a forecast for the rest of each period."
        actions={
          priced && (
            <span className="text-[13px] text-muted">
              Today so far <span className="font-semibold tabular-nums text-ink">{formatUSD(report.todaySpent)}</span>
            </span>
          )
        }
      />

      <div className="mt-6 space-y-4">
        {report.degraded && (
          <Notice tone="warning" title="Costs unavailable">
            ccusage couldn&apos;t run ({report.degraded.detail}), so spend can&apos;t be checked against budgets.
          </Notice>
        )}

        <BudgetsClient
          budgets={budgets}
          statuses={report.statuses}
          options={options}
          generatedAt={report.generatedAt}
          priced={priced}
        />

        <Panel
          title="In your status line"
          description="See today's spend and your budgets under the prompt in Claude Code, without opening this page."
        >
          <div className="grid gap-6 lg:grid-cols-2">
            <ol className="space-y-4 text-[13px] leading-[1.55] text-body">
              <li>
                <span className="font-medium text-ink">1. Install the command once:</span>
                <code className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-terminal px-3 py-2 font-mono text-[12.5px] text-on-inverse">
                  npm i -g @paragtech31/agentsessions
                  <CopyButton
                    text="npm i -g @paragtech31/agentsessions"
                    iconOnly
                    label="Copy install command"
                    className="rounded-md p-1 text-on-inverse-soft hover:bg-terminal-raised hover:text-on-inverse"
                  />
                </code>
              </li>
              <li>
                <span className="font-medium text-ink">2. Add this to</span>{" "}
                <code className="rounded bg-surface-soft px-1 py-0.5 font-mono text-[12px]">~/.claude/settings.json</code>
                <span className="font-medium text-ink">:</span>
                <div className="relative mt-1.5">
                  <pre className="overflow-x-auto rounded-lg bg-terminal px-3 py-2.5 font-mono text-[12.5px] leading-[1.6] text-on-inverse">
                    {STATUS_LINE}
                  </pre>
                  <CopyButton
                    text={STATUS_LINE}
                    message="Status line setting copied"
                    className={cx(
                      buttonClass("ghost", "sm"),
                      "absolute right-2 top-2 text-on-inverse-soft hover:bg-terminal-raised hover:text-on-inverse",
                    )}
                  />
                </div>
              </li>
            </ol>
            <div className="space-y-3 text-[13px] leading-[1.55] text-body">
              <p>
                It shows the session&apos;s cost, today&apos;s spend, and up to two budgets: the one for the project
                you&apos;re in, and whichever other budget is closest to its limit. Each turns amber at its warning
                level and red once it&apos;s over, with the forecast when it&apos;s heading over.
              </p>
              <p className="text-muted">
                It prints instantly from a snapshot refreshed in the background: every two minutes while this app is
                running, every ten minutes otherwise. Run{" "}
                <code className="rounded bg-surface-soft px-1 py-0.5 font-mono text-[12px]">agentsessions budgets</code> for
                the full list in a terminal.
              </p>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
