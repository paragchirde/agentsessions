import type { Metadata } from "next";
import { detectAgents, type DetectedAgent } from "@/lib/agents/detect";
import { agentLabel } from "@/lib/agents/types";
import { formatCompact, formatNumber, formatUSD, shareText } from "@/lib/format";
import type { AnalyticsView } from "@/lib/query/analytics";
import { buildBuckets, defaultGranularity, parseDay } from "@/lib/query/buckets";
import { PERIODS, parsePeriod } from "@/lib/query/period";
import { lastWeeks, tokenSplit } from "@/lib/query/stats";
import { getAnalytics } from "@/lib/sessions";
import { modelPrices } from "@/lib/usage/pricing";
import { AGENT_COLOR, agentColor, OTHER_COLOR } from "../components/agent-colors";
import { ChevronDownIcon, DownloadIcon } from "../components/icons";
import { Badge, buttonClass, cx, EmptyState, Notice, PageHeader, Panel, Swatch } from "../components/ui";
import { PagedTable } from "../components/pager";
import { Menu, menuItemClass } from "../components/ui-client";
import {
  ActivityCalendar,
  BarList,
  SessionDistribution,
  ShareBar,
  SpendOverTime,
  Sparkline,
  TokenSpend,
  type BarRow,
  type Series,
} from "./charts";
import { PeriodFilter } from "./period-filter";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Analytics" };

const FAILURE_TEXT: Record<NonNullable<AnalyticsView["degraded"]>["reason"], string> = {
  missing: "ccusage isn't installed",
  timeout: "ccusage timed out",
  exit: "ccusage exited with an error",
  "bad-json": "ccusage returned output that isn't JSON",
  "bad-shape": "ccusage returned JSON in a format this version doesn't recognize",
};

// The calendar shows at most a year of weeks; longer periods show the latest.
const CALENDAR_WEEKS = 53;

// Agents with a color slot, in slot order; anything else folds into Other.
function agentSeries(a: AnalyticsView): Series[] {
  const present = new Set(a.byAgent.map((r) => r.agent));
  const series = Object.keys(AGENT_COLOR)
    .filter((id) => present.has(id))
    .map((id) => ({ key: id, label: agentLabel(id), color: AGENT_COLOR[id] }));
  if ([...present].some((id) => !AGENT_COLOR[id])) series.push({ key: "other", label: "Other", color: OTHER_COLOR });
  return series;
}

function day(iso: string, year = true): string {
  return parseDay(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const periodKey = parsePeriod((await searchParams).period);
  const P = PERIODS[periodKey];
  const [a, agents] = await Promise.all([getAnalytics(P.days), detectAgents()]);
  const priced = a.source === "ccusage";
  // Per-token prices (from ccusage's own table) split each model's cost by token type.
  const prices = priced ? await modelPrices(a.byModel.filter((m) => m.priced).map((m) => m.model)) : {};
  const split = tokenSplit(a.byModel, prices);

  const metric = priced ? "cost" : "tokens";
  const money = (cost: number | null, tokens: number) => (priced ? formatUSD(cost) : formatCompact(tokens));
  const series = agentSeries(a);
  const p = a.period;
  const allTime = a.window.days === null;
  const sameYear = a.window.since.slice(0, 4) === a.window.until.slice(0, 4);
  const range = allTime
    ? `Since ${day(a.window.since)} · ${formatNumber(p.days)} days`
    : `${day(a.window.since, !sameYear)} – ${day(a.window.until)} · compared with the ${P.label} before`;
  const prevLabel = `previous ${P.label}`;
  const detected = agents.filter((x) => x.detected && x.support !== "none").length;

  // Sparklines follow the spend chart's default columns (days, weeks or months).
  const sparkG = defaultGranularity(a.byDay);
  const spark = buildBuckets(a.byDay, sparkG);
  const sparkUnit = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" }[sparkG];

  const calendarDays = lastWeeks(a.byDay, CALENDAR_WEEKS);
  const dist = a.distribution;

  const modelRows: BarRow[] = a.byModel.map((m) => ({
    key: m.model,
    label: m.model,
    value: priced ? (m.cost ?? 0) : m.total,
    valueLabel: priced ? (m.priced ? formatUSD(m.cost) : formatCompact(m.total)) : formatCompact(m.total),
    note: priced && !m.priced ? "no price" : undefined,
    meta: `${formatNumber(m.sessions)} sessions · ${formatCompact(m.total)} tokens`,
    tip: [
      ...(priced && m.priced ? [`${shareText(m.cost ?? 0, a.totals.cost ?? 0, 1)} of spend`] : []),
      `${formatNumber(m.tokens.output)} output · ${formatNumber(m.tokens.input)} input`,
      `${formatNumber(m.tokens.cacheRead)} cache read · ${formatNumber(m.tokens.cacheWrite)} cache write`,
      ...(priced && !m.priced ? ["ccusage has no price for this model; left out of totals"] : []),
    ],
  }));

  const projectRows: BarRow[] = a.byProject.map((r) => ({
    key: r.key,
    label: r.projectPath ? r.projectName : "Unattributed",
    value: priced ? (r.cost ?? 0) : r.total,
    valueLabel: money(r.cost, r.total),
    meta: `${formatNumber(r.sessions)} sessions · ${r.agents.map(agentLabel).join(", ")}`,
    color: r.projectPath ? undefined : OTHER_COLOR,
    tip: [
      r.projectPath ?? "Usage from sessions AgentSessions can't list (deleted or archived)",
      `${formatCompact(r.total)} tokens`,
    ],
  }));
  const totalWeight = a.byAgent.reduce((n, r) => n + (priced ? (r.cost ?? 0) : r.total), 0);
  const agentSegments = a.byAgent.map((r) => ({
    key: r.agent,
    label: r.label,
    value: priced ? (r.cost ?? 0) : r.total,
    color: agentColor(r.agent),
    valueLabel: money(r.cost, r.total),
    tip: `${formatNumber(r.sessions)} sessions`,
  }));

  const branches = a.byBranch;
  const branchMax = Math.max(...branches.map((b) => (priced ? (b.cost ?? 0) : b.total)), Number.EPSILON);
  const exportQuery = allTime ? "" : `&since=${a.window.since}`;
  const empty = p.total === 0;
  const noUsage = empty ? <EmptyState title="No usage in this period" className="py-10" /> : null;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <PageHeader
        title="Analytics"
        description={
          <>
            Spend and tokens across {detected} coding {detected === 1 ? "agent" : "agents"} on this machine.{" "}
            {priced ? (
              <>
                Costs from ccusage {a.ccusageVersion ?? ""},{" "}
                {a.pricing === "offline" ? "priced with its built-in table (offline)." : "with live LiteLLM prices."}
              </>
            ) : (
              "Token counts from AgentSessions’ own parser, without prices."
            )}
          </>
        }
      />

      <div className="mt-4">
        <PeriodFilter
          current={periodKey}
          range={range}
          actions={
            <Menu
              buttonClassName={buttonClass("secondary")}
              label={
                <>
                  <DownloadIcon size={14} />
                  Export
                  <ChevronDownIcon size={13} className="-mr-0.5 text-muted" />
                </>
              }
            >
              <a href={`/api/export?format=csv${exportQuery}`} className={menuItemClass}>
                <DownloadIcon size={15} className="mt-0.5 text-muted" />
                <span>
                  <span className="block font-medium text-ink">CSV</span>
                  <span className="block text-[12px] text-muted">One row per day, agent, model, project and branch</span>
                </span>
              </a>
              <a href={`/api/export?format=json${exportQuery}`} className={menuItemClass}>
                <DownloadIcon size={15} className="mt-0.5 text-muted" />
                <span>
                  <span className="block font-medium text-ink">JSON</span>
                  <span className="block text-[12px] text-muted">The same rows, for a team roll-up</span>
                </span>
              </a>
              <p className="mx-1 mt-1 border-t border-hairline px-1.5 pb-1 pt-2 text-[11.5px] leading-[1.5] text-muted">
                Covers the selected period. No prompts, code or file paths; projects are hashed unless named in{" "}
                <code className="font-mono">~/.agentsessions/clients.json</code>. From a terminal:{" "}
                <code className="font-mono">agentsessions export</code>.
              </p>
            </Menu>
          }
        >
          <div className="space-y-4">
            {a.degraded && (
              <Notice tone="warning" title="Costs unavailable">
                {FAILURE_TEXT[a.degraded.reason]}, so this page shows token counts from AgentSessions&rsquo; own parser
                instead. <span className="font-mono text-[12px]">{a.degraded.detail}</span>
              </Notice>
            )}
            {a.versionWarning && (
              <Notice tone="warning" title="Untested ccusage version">
                {a.versionWarning}. Numbers may be wrong if its JSON format changed.
              </Notice>
            )}

            {/* KPIs: the period against the one before it */}
            <section
              aria-label="Summary"
              className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-hairline bg-hairline shadow-card sm:grid-cols-2 xl:grid-cols-4"
            >
              <Kpi
                label={priced ? "Spend" : "Tokens"}
                value={priced ? formatUSD(p.cost) : formatCompact(p.total)}
                delta={
                  allTime ? null : (
                    <Delta
                      now={priced ? (p.cost ?? 0) : p.total}
                      prev={priced ? (p.prevCost ?? 0) : p.prevTotal}
                      hasPrev={p.hasPrev}
                      upIsBad={priced}
                    />
                  )
                }
                sub={
                  allTime
                    ? `Over ${formatNumber(p.days)} days`
                    : p.hasPrev
                      ? `vs ${priced ? formatUSD(p.prevCost) : formatCompact(p.prevTotal)} in the ${prevLabel}`
                      : `No usage in the ${prevLabel}`
                }
                foot={
                  <>
                    <Sparkline values={spark.map((b) => (priced ? b.cost : b.total))} label={`${sparkUnit} ${priced ? "spend" : "tokens"}`} />
                    <FootNote>
                      {p.activeDays > 0
                        ? `${priced ? formatUSD((p.cost ?? 0) / p.days) : formatCompact(Math.round(p.total / p.days))} a day on average`
                        : "No usage yet"}
                    </FootNote>
                  </>
                }
              />
              <Kpi
                label="Sessions"
                value={formatNumber(p.sessions)}
                delta={allTime ? null : <Delta now={p.sessions} prev={p.prevSessions} hasPrev={p.prevSessions > 0} upIsBad={null} />}
                sub={
                  dist
                    ? `Median ${priced ? formatUSD(dist.median) : formatCompact(Math.round(dist.median))} · 90th percentile ${
                        priced ? formatUSD(dist.p90) : formatCompact(Math.round(dist.p90))
                      }`
                    : "No sessions in this period"
                }
                foot={
                  <>
                    <ActiveDays active={p.activeDays} total={p.days} />
                    <FootNote>
                      Active on {formatNumber(p.activeDays)} of {formatNumber(p.days)} days
                    </FootNote>
                  </>
                }
              />
              <Kpi
                label="Tokens"
                value={formatCompact(p.total)}
                delta={allTime ? null : <Delta now={p.total} prev={p.prevTotal} hasPrev={p.hasPrev} upIsBad={null} />}
                sub={`${formatNumber(a.totals.models)} ${a.totals.models === 1 ? "model" : "models"} · ${formatNumber(a.totals.toolCalls)} tool calls`}
                foot={
                  <>
                    <Sparkline values={spark.map((b) => b.total)} label={`${sparkUnit} tokens`} />
                    <FootNote>{formatNumber(p.total)} in total</FootNote>
                  </>
                }
              />
              <Kpi
                label="Cache hit rate"
                value={a.cacheHitRate === null ? "—" : `${Math.round(a.cacheHitRate * 100)}%`}
                sub={
                  split.cacheSavings !== null && split.cacheSavings >= 0.01
                    ? `≈ ${formatUSD(split.cacheSavings)} saved vs resending context as fresh input`
                    : "Of prompt tokens, read from cache"
                }
                foot={
                  a.cacheHitRate !== null && (
                    <>
                      <div
                        className="flex h-2 w-full gap-[2px] overflow-hidden rounded-full"
                        role="meter"
                        aria-valuenow={Math.round(a.cacheHitRate * 100)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label="Cache hit rate"
                      >
                        <div className="h-full rounded-l-full" style={{ width: `${a.cacheHitRate * 100}%`, background: "var(--viz-bar)" }} />
                        <div className="h-full flex-1 rounded-r-full bg-surface-strong" />
                      </div>
                      <FootNote>Cache reads bill at a fraction of fresh input</FootNote>
                    </>
                  )
                }
              />
            </section>

            {a.unpricedModels.length > 0 && (
              <Notice tone="info" title="Models without a price">
                ccusage has no price for{" "}
                {a.unpricedModels.map((m, i) => (
                  <span key={m}>
                    {i > 0 && ", "}
                    <code className="font-mono text-[12px] text-body-strong">{m}</code>
                  </span>
                ))}
                . Their tokens are counted, but they are left out of every cost total rather than counted as free.
              </Notice>
            )}

            <Panel
              title={priced ? "Spend over time" : "Tokens over time"}
              description="Stacked by agent. The dashed line is the average."
            >
              {noUsage ?? <SpendOverTime key={periodKey} days={a.byDay} series={series} metric={metric} />}
            </Panel>

            <Panel title="Activity" description={`Each square is a day, shaded by ${priced ? "spend" : "tokens"}.`}>
              <ActivityCalendar
                days={calendarDays.map((d) => ({ date: d.date, value: priced ? (d.cost ?? 0) : d.total, sessions: d.sessions }))}
                metric={metric}
                note={calendarDays.length < a.byDay.length ? `Showing the last ${CALENDAR_WEEKS} weeks.` : undefined}
              />
            </Panel>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title={priced ? "Spend by agent" : "Tokens by agent"} description="Each agent's share of the period.">
                {a.byAgent.length === 0 ? (
                  noUsage
                ) : (
                  <>
                    <ShareBar segments={agentSegments} />
                    <ul className="mt-4 divide-y divide-hairline-soft">
                      {a.byAgent.map((r) => (
                        <li key={r.agent} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                          <span className="flex min-w-0 items-center gap-2">
                            <Swatch color={agentColor(r.agent)} />
                            <span className="truncate font-medium text-body-strong">{r.label}</span>
                            {r.browsable === 0 && <Badge>cost only</Badge>}
                          </span>
                          <span className="flex shrink-0 items-baseline gap-3 tabular-nums">
                            <span className="text-[12px] text-muted">{formatNumber(r.sessions)} sessions</span>
                            <span className="w-12 text-right text-[12px] text-muted">
                              {shareText(priced ? (r.cost ?? 0) : r.total, totalWeight, 1)}
                            </span>
                            <span className="w-20 text-right font-medium text-ink">{money(r.cost, r.total)}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </Panel>

              <Panel title={priced ? "Spend by model" : "Tokens by model"} description="Highest first. Hover for the token mix.">
                {modelRows.length ? <BarList rows={modelRows} mono pageSize={10} noun="models" /> : noUsage}
              </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel
                title={priced ? "Tokens vs spend by type" : "Tokens by type"}
                description={`What each token type is of the volume${split.spend ? ", and of the bill" : ""}.`}
              >
                {p.total === 0 ? (
                  noUsage
                ) : (
                  <>
                    <TokenSpend tokens={split.tokens} spend={split.spend} />
                    <p className="mt-4 text-[12px] leading-[1.55] text-muted">
                      {split.spend
                        ? `Spend per type is estimated from ccusage's per-token price for each model, scaled to the cost it reported${
                            split.coverage < 0.995 ? `; it covers ${Math.round(split.coverage * 100)}% of spend` : ""
                          }.`
                        : "Spend per type needs ccusage's prices, which aren't available."}
                    </p>
                  </>
                )}
              </Panel>

              <Panel
                title={priced ? "Cost per session" : "Tokens per session"}
                description={`Sessions grouped by ${priced ? "cost" : "size"} on a log scale.`}
              >
                {dist ? <SessionDistribution dist={dist} metric={metric} /> : <EmptyState title="No sessions in this period" className="py-10" />}
              </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title={priced ? "Spend by project" : "Tokens by project"} description="A project worked on with several agents is one row.">
                {projectRows.length ? <BarList rows={projectRows} pageSize={8} noun="projects" /> : noUsage}
              </Panel>

              <Panel title="By branch" description="Project branches, highest first.">
                {branches.length === 0 ? (
                  <EmptyState title="No branches recorded" className="py-10">
                    No session in this period recorded a git branch.
                  </EmptyState>
                ) : (
                  <PagedTable
                    pageSize={10}
                    noun="branches"
                    wrapperClassName="-mx-1 overflow-x-auto"
                    className="w-full text-left text-[13px]"
                    headClassName="text-[12px] text-muted"
                    bodyClassName="divide-y divide-hairline-soft tabular-nums"
                    head={
                      <tr className="border-b border-hairline">
                        <th className="px-1 py-2 font-medium">Project</th>
                        <th className="px-1 py-2 font-medium">Branch</th>
                        <th className="px-1 py-2 text-right font-medium">Sessions</th>
                        <th className="px-1 py-2 text-right font-medium">{priced ? "Spend" : "Tokens"}</th>
                      </tr>
                    }
                    rows={branches.map((b) => {
                      const v = priced ? (b.cost ?? 0) : b.total;
                      return (
                        <tr key={`${b.projectPath}\u0000${b.branch}`}>
                          <td className="max-w-[140px] truncate px-1 py-2 text-body-strong">{b.projectName}</td>
                          <td className="max-w-[180px] truncate px-1 py-2 font-mono text-[12px] text-body">{b.branch}</td>
                          <td className="px-1 py-2 text-right text-muted">{b.sessions}</td>
                          <td className="px-1 py-2 text-right">
                            {/* inline bar: the table stays the record, the bar makes it scannable */}
                            <span className="flex items-center justify-end gap-2.5">
                              <span className="hidden h-2 w-16 sm:flex" aria-hidden>
                                <span
                                  className="ml-auto h-full rounded-l-[3px]"
                                  style={{ width: `max(2px, ${(v / branchMax) * 100}%)`, background: "var(--viz-bar)" }}
                                />
                              </span>
                              <span className="w-16 font-medium text-ink">{money(b.cost, b.total)}</span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  />
                )}
              </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Tool calls" description="From sessions active in the period, counted whole.">
                {a.byTool.length === 0 ? (
                  <EmptyState title="No tool calls recorded" className="py-10" />
                ) : (
                  <BarList
                    mono
                    pageSize={10}
                    noun="tools"
                    rows={a.byTool.map((t) => ({
                      key: t.tool,
                      label: t.tool,
                      value: t.count,
                      valueLabel: formatNumber(t.count),
                      tip: [`${shareText(t.count, a.totals.toolCalls, 1)} of all tool calls`],
                    }))}
                  />
                )}
              </Panel>

              <Panel title="Data sources" description="The agents found on this machine and where they keep their history.">
                <AgentList agents={agents} />
              </Panel>
            </div>
          </div>
        </PeriodFilter>
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  delta,
  sub,
  foot,
}: {
  label: string;
  value: string;
  delta?: React.ReactNode;
  sub: string;
  foot?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col bg-surface px-5 pb-4 pt-4">
      <div className="text-[12.5px] font-medium text-muted">{label}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[28px] font-semibold leading-none tracking-[-0.02em] text-ink">{value}</span>
        {delta}
      </div>
      <div className="mt-2 truncate text-[12px] text-muted" title={sub}>
        {sub}
      </div>
      {foot && <div className="mt-auto pt-4">{foot}</div>}
    </div>
  );
}

function FootNote({ children }: { children: React.ReactNode }) {
  return <div className="mt-1.5 truncate text-[11.5px] text-muted-soft">{children}</div>;
}

// Active days as a strip of ticks: the period at a glance, no axes.
function ActiveDays({ active, total }: { active: number; total: number }) {
  const share = total ? active / total : 0;
  return (
    <div className="flex h-10 items-end" aria-hidden>
      <div className="flex h-2 w-full gap-[2px] overflow-hidden rounded-full">
        <div className="h-full rounded-l-full" style={{ width: `${share * 100}%`, background: "var(--viz-other)" }} />
        <div className="h-full flex-1 rounded-r-full bg-surface-strong" />
      </div>
    </div>
  );
}

// Signed change vs the previous window. Direction is shown with an arrow and
// words, never color alone; color only says whether the move is good.
function Delta({
  now,
  prev,
  hasPrev,
  upIsBad,
}: {
  now: number;
  prev: number;
  hasPrev: boolean;
  upIsBad: boolean | null; // null = neutral metric
}) {
  if (!hasPrev || prev <= 0) return null;
  const change = (now - prev) / prev;
  const flat = Math.abs(change) < 0.005;
  const up = change >= 0;
  const tone =
    upIsBad === null || flat ? "bg-surface-soft text-muted" : up === upIsBad ? "bg-error/10 text-error" : "bg-success/10 text-success";
  return (
    <span className={cx("inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold tabular-nums", tone)}>
      {flat ? "±0%" : `${up ? "▲" : "▼"} ${Math.abs(change * 100).toFixed(Math.abs(change) < 0.1 ? 1 : 0)}%`}
    </span>
  );
}

const SUPPORT: Record<DetectedAgent["support"], { text: string; tone: "success" | "neutral" | "outline" }> = {
  browse: { text: "Sessions + cost", tone: "success" },
  "cost-only": { text: "Cost only", tone: "neutral" },
  none: { text: "Not stored locally", tone: "outline" },
};

function AgentList({ agents }: { agents: DetectedAgent[] }) {
  const shown = agents.filter((a) => a.detected);
  if (shown.length === 0) return <EmptyState title="No coding agent data found" className="py-10" />;
  return (
    <ul className="divide-y divide-hairline-soft">
      {shown.map((a) => (
        <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-[13px] font-medium text-body-strong">
              <Swatch color={agentColor(a.id)} />
              {a.label}
            </span>
            <span className="mt-0.5 block truncate pl-[18px] font-mono text-[11.5px] text-muted" title={a.location}>
              {a.location}
            </span>
          </span>
          <Badge tone={SUPPORT[a.support].tone} title={a.note}>
            {SUPPORT[a.support].text}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
