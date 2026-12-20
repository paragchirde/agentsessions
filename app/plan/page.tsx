import type { Metadata } from "next";
import { formatCompact, formatDateTime, formatDuration, formatUSD } from "@/lib/format";
import { MIN_ACTIVE_MINUTES, PEAK_DAYS, type PlanView, type WindowRow } from "@/lib/plan/evaluate";
import { getPlanReport } from "@/lib/plan/report";
import { cx, EmptyState, Notice, PageHeader, Panel } from "../components/ui";
import { PlanPicker } from "./plan-picker";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Plan" };

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export default async function PlanPage() {
  const { view, degraded } = await getPlanReport();

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <PageHeader
        title="Plan"
        description="Claude Code's 5-hour usage windows, how fast the current one is burning, and whether a flat plan beats paying per token. Figures are Claude Code usage at API prices, from ccusage."
      />

      <div className="mt-6 space-y-4">
        {degraded && (
          <Notice tone="warning" title="Usage windows unavailable">
            ccusage couldn&apos;t run ({degraded.detail}), so windows and plan value can&apos;t be shown.
          </Notice>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <CurrentWindow view={view} />
          <ThisMonth view={view} known={!degraded} />
        </div>

        <Panel
          title="Your plan"
          description="Pick what you pay for Claude. It's saved on this machine and used for the comparison below."
        >
          <PlanPicker settings={view.settings} />
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <PlansCompared view={view} known={!degraded} />
          <RecentWindows view={view} />
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="mt-0.5 text-[20px] font-semibold tabular-nums tracking-[-0.01em] text-ink">{value}</div>
      {sub && <div className="text-[12px] text-muted-soft">{sub}</div>}
    </div>
  );
}

function Meter({ share, label }: { share: number; label: string }) {
  const pctValue = Math.min(share, 1) * 100;
  const tone = share >= 1 ? "bg-error" : share >= 0.8 ? "bg-warning" : "bg-accent";
  return (
    <div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-strong" role="meter" aria-label={label} aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx("h-full rounded-full", tone)} style={{ width: `${pctValue}%` }} />
      </div>
      <div className="mt-1.5 text-[12px] text-muted">{label}</div>
    </div>
  );
}

function CurrentWindow({ view }: { view: PlanView }) {
  const a = view.active;
  if (!a) {
    return (
      <Panel title="Current window" description="Claude counts usage in 5-hour windows that start with your first prompt.">
        <EmptyState title="No window open right now">
          The next Claude Code prompt starts a new 5-hour window.
          {view.peak && (
            <> Your busiest one in the last {PEAK_DAYS} days used {formatCompact(view.peak.totalTokens)} tokens.</>
          )}
        </EmptyState>
      </Panel>
    );
  }
  return (
    <Panel
      title="Current window"
      description={`${time(a.start)} – ${time(a.end)} · ${formatDuration(a.remainingMinutes * 60_000)} left`}
    >
      <div className="grid grid-cols-3 gap-4">
        <Stat label="Used so far" value={formatUSD(a.cost)} sub={`${formatCompact(a.totalTokens)} tokens`} />
        <Stat
          label="Burn rate"
          value={a.costPerHour === null ? "—" : `${formatUSD(a.costPerHour)}/h`}
          sub={
            !a.settled
              ? `After ${MIN_ACTIVE_MINUTES} min of use`
              : a.tokensPerMinute === null
                ? undefined
                : `${formatCompact(Math.round(a.tokensPerMinute))} tokens/min`
          }
        />
        <Stat
          label="At this pace"
          value={a.settled ? formatUSD(a.projectedCost) : "—"}
          sub={
            !a.settled
              ? "Too early to tell"
              : a.projectedTokens === null
                ? undefined
                : `${formatCompact(a.projectedTokens)} tokens by ${time(a.end)}`
          }
        />
      </div>
      {a.shareOfPeak !== null && view.peak && (
        <div className="mt-5">
          <Meter
            share={a.shareOfPeak}
            label={`${a.settled ? "At this pace, " : "So far, "}${Math.round(a.shareOfPeak * 100)}% of your busiest window in the last ${PEAK_DAYS} days (${formatCompact(view.peak.totalTokens)} tokens on ${formatDateTime(Date.parse(view.peak.start))}). Plan limits aren't published in tokens, so your own peak is the yardstick.`}
          />
        </div>
      )}
    </Panel>
  );
}

// `known` is false when ccusage couldn't run: no windows means no data, not
// a month of zero spend.
function ThisMonth({ view, known }: { view: PlanView; known: boolean }) {
  const m = view.month;
  const price = view.price;
  const flat = price !== null;
  const net = flat ? m.compared - price : null;
  const pace = m.basis === "pace";
  return (
    <Panel
      title={m.label}
      description={`Day ${m.dayOfMonth} of ${m.daysInMonth}${known ? ` · ${m.windows} ${m.windows === 1 ? "window" : "windows"}` : ""}`}
    >
      <div className="grid grid-cols-3 gap-4">
        <Stat label="At API prices" value={known ? formatUSD(m.apiValue) : "—"} sub="Claude Code this month" />
        <Stat
          label="Month-end pace"
          value={known ? formatUSD(m.projectedApiValue) : "—"}
          sub={m.projectedApiValue === null ? "After the first day" : "If this pace holds"}
        />
        <Stat label={view.plan.label} value={flat ? formatUSD(price) : "Per token"} sub={flat ? "per month" : "You pay the API column"} />
      </div>
      <p className="mt-5 text-[13px] leading-[1.55] text-body">
        {!known ? (
          <>Usage can&apos;t be priced until ccusage runs.</>
        ) : !flat ? (
          <>You pay per token, so this month costs {formatUSD(m.apiValue)} so far. The comparison shows what each flat plan would have cost instead.</>
        ) : net! >= 0 ? (
          <>
            {pace ? "At this pace your plan covers " : "Your plan has already covered "}
            <span className="font-semibold text-ink">{formatUSD(m.compared)}</span> of API-priced usage
            {pace ? " this month" : ""} for {formatUSD(price)}:{" "}
            <span className="font-semibold text-ink">{formatUSD(net)}</span> more than it costs
            {price > 0 && <> ({(m.compared / price).toFixed(1)}× its price)</>}.
          </>
        ) : pace ? (
          <>
            At this pace the month comes to {formatUSD(m.compared)} at API prices, {formatUSD(-net!)} less than the plan
            costs. Paying per token would be cheaper unless usage picks up.
          </>
        ) : (
          <>
            So far this month you&apos;ve used {formatUSD(m.apiValue)} at API prices. There&apos;s a pace to compare with
            the plan after the first day.
          </>
        )}
      </p>
    </Panel>
  );
}

function PlansCompared({ view, known }: { view: PlanView; known: boolean }) {
  const api = view.month.compared;
  const basis = view.month.basis === "pace" ? "at this month's pace" : "so far this month";
  return (
    <Panel
      title="Plans compared"
      description={`Claude Code usage priced per token ${basis}, against each flat plan. A flat plan is capped by its usage limits, so a big number here can also mean you'd hit them.`}
    >
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            <th className="pb-2 font-medium">Plan</th>
            <th className="pb-2 text-right font-medium">Price</th>
            <th className="pb-2 text-right font-medium">vs. per token</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline-soft">
          <tr>
            <td className="py-2 text-ink">API (pay as you go){view.settings.plan === "api" && <Yours />}</td>
            <td className="py-2 text-right tabular-nums text-body">{known ? formatUSD(api) : "—"}</td>
            <td className="py-2 text-right tabular-nums text-muted">—</td>
          </tr>
          {view.comparison.map((p) => (
            <tr key={p.id}>
              <td className="py-2 text-ink">
                {p.label}
                {view.settings.plan === p.id && <Yours />}
              </td>
              <td className="py-2 text-right tabular-nums text-body">{formatUSD(p.price)}</td>
              <td
                className={cx("py-2 text-right tabular-nums", known && p.net !== null && p.net >= 0 ? "text-success" : "text-muted")}
              >
                {!known || p.net === null ? "—" : p.net >= 0 ? `saves ${formatUSD(p.net)}` : `costs ${formatUSD(-p.net)} more`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function Yours() {
  return <span className="ml-2 rounded-full bg-surface-strong px-1.5 py-0.5 text-[11px] font-medium text-muted">yours</span>;
}

function RecentWindows({ view }: { view: PlanView }) {
  const rows = view.recent;
  const max = Math.max(view.peak?.totalTokens ?? 0, ...rows.map((r) => r.totalTokens), 1);
  return (
    <Panel title="Last 7 days" description="Each 5-hour window, sized against your busiest one.">
      {rows.length === 0 ? (
        <EmptyState title="No windows in the last 7 days">They appear here once Claude Code is used.</EmptyState>
      ) : (
        <ul className="space-y-2.5">
          {rows.map((r: WindowRow) => (
            <li key={r.start} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-[12.5px]">
              <span className="truncate text-body">
                {new Date(r.start).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}, {time(r.start)}
              </span>
              <span className="h-1.5 overflow-hidden rounded-full bg-surface-strong">
                <span
                  className={cx("block h-full rounded-full", r.active ? "bg-accent" : "bg-ink/40")}
                  style={{ width: `${Math.max(2, (r.totalTokens / max) * 100)}%` }}
                />
              </span>
              <span className="text-right tabular-nums text-muted">
                {formatUSD(r.cost)} · {formatCompact(r.totalTokens)}
                {r.active && <span className="ml-1 text-accent">now</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
