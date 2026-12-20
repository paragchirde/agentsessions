"use client";

// Analytics charts, hand-built (no chart library) to the dataviz mark specs:
// bars <= 24px thick with a 4px rounded data end, a 2px surface gap between
// touching fills, hairline solid gridlines, text in text tokens (never the
// series color), a hover/focus tooltip on every mark, and a table view for
// values the marks don't label. Colors come from the validated --viz-*
// tokens in globals.css.

import { useEffect, useRef, useState } from "react";
import { formatCompact, formatNumber, formatUSD, pct, shareText } from "@/lib/format";
import {
  allowedGranularities,
  bucketAverage,
  buildBuckets,
  defaultGranularity,
  shortDate,
  type DayPoint,
  type Granularity,
} from "@/lib/query/buckets";
import { calendar, rhythm, weekdayName, type Distribution } from "@/lib/query/stats";
import { ChevronRightIcon } from "../components/icons";
import { Pager, usePagination } from "../components/pager";
import { Segmented } from "../components/ui-client";

const TABLE_PAGE_SIZE = 12; // rows per page in the "Show data table" tables

export type Series = { key: string; label: string; color: string };
export type Metric = "cost" | "tokens";

const fmt = (metric: Metric, v: number | null) => (metric === "cost" ? formatUSD(v) : formatCompact(v ?? 0));

// Axis ticks are already round: no cents on whole dollars.
const tickLabel = (metric: Metric, t: number) =>
  metric === "tokens" ? formatCompact(t) : t === 0 ? "$0" : Number.isInteger(t) ? `$${formatCompact(t)}` : `$${t}`;

// Round axis maximum and 4-5 clean ticks (0, 25, 50…; 0, 2K, 4K…).
export function niceScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough) ?? 10 * mag;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return { top, ticks };
}

// Keep a tooltip inside the chart: anchor it left, centered or right of
// the hovered mark depending on where the mark sits.
function tipAlign(i: number, n: number): "left" | "center" | "right" {
  return i < n / 3 ? "left" : i > (2 * n) / 3 ? "right" : "center";
}
const ALIGN_CLASS = { left: "", center: "-translate-x-1/2", right: "-translate-x-full" };

/* ── shared pieces ──────────────────────────────────────────────────── */

export function Tooltip({
  children,
  className = "",
  style,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      role="tooltip"
      style={style}
      className={`pointer-events-none absolute z-30 min-w-[168px] rounded-lg bg-inverse px-3 py-2.5 text-[12px] leading-[1.55] text-on-inverse-soft shadow-pop ${className}`}
    >
      {children}
    </div>
  );
}

// Tooltip rows key their series with a short stroke, value first.
export function TipRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      {color && <span className="h-[2px] w-2.5 shrink-0 rounded-full" style={{ background: color }} />}
      <span className="font-medium tabular-nums text-on-inverse">{value}</span>
      <span className="truncate">{label}</span>
    </div>
  );
}

export function Legend({
  items,
}: {
  items: { label: string; color: string; value?: string; line?: boolean }[];
}) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5 text-[12px] text-muted">
          {i.line ? (
            <span className="h-0 w-3.5 shrink-0 border-t-[1.5px] border-dashed" style={{ borderColor: i.color }} />
          ) : (
            <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: i.color }} />
          )}
          {i.label}
          {i.value && <span className="font-medium tabular-nums text-body-strong">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

export function DetailsSummary({ children }: { children: React.ReactNode }) {
  return (
    <summary className="inline-flex cursor-pointer select-none list-none items-center gap-1 font-medium hover:text-ink [&::-webkit-details-marker]:hidden">
      <ChevronRightIcon size={13} className="transition-transform group-open/table:rotate-90" />
      {children}
    </summary>
  );
}

/* ── Sparkline (stat tiles) ─────────────────────────────────────────── */

// De-emphasis line with the latest point in the accent; no axes. It
// stretches to its container, so the dot is HTML and stays round.
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const w = 200;
  const h = 40;
  const max = Math.max(...values, Number.EPSILON);
  const pts = values.map((v, i) => [(i / Math.max(values.length - 1, 1)) * w, h - 3 - (v / max) * (h - 6)]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const [, ly] = pts[pts.length - 1] ?? [0, h];
  return (
    <div role="img" aria-label={label} className="relative h-10 w-full">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
        <polygon points={`0,${h} ${line} ${w},${h}`} fill="var(--viz-bar)" opacity={0.1} />
        <polyline
          points={line}
          fill="none"
          stroke="var(--viz-other)"
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
        style={{ left: "100%", top: `${(ly / h) * 100}%`, background: "var(--viz-bar)" }}
      />
    </div>
  );
}

/* ── Spend over time: stacked columns by agent ─────────────────────── */

const GRANULARITY: Record<Granularity, { label: string; column: string; unit: string }> = {
  daily: { label: "Daily", column: "Day", unit: "day" },
  weekly: { label: "Weekly", column: "Week of", unit: "week" },
  monthly: { label: "Monthly", column: "Month", unit: "month" },
};

// Label the latest column, then every `step` back, so at most ~8 labels.
function labelStep(n: number, g: Granularity): number {
  if (g === "daily") return n <= 10 ? 1 : n <= 45 ? 7 : 14;
  if (g === "weekly") return n <= 8 ? 1 : n <= 20 ? 2 : n <= 32 ? 4 : 8;
  return n <= 13 ? 1 : n <= 26 ? 2 : 3;
}

export function SpendOverTime({ days, series, metric }: { days: DayPoint[]; series: Series[]; metric: Metric }) {
  const allowed = allowedGranularities(days);
  const [granularity, setGranularity] = useState<Granularity>(() => defaultGranularity(days));
  const [active, setActive] = useState<number | null>(null);
  const g = GRANULARITY[granularity];
  const buckets = buildBuckets(days, granularity);
  const keys = new Set(series.map((s) => s.key));

  // Per-bucket stacks in series order; unknown agents fold into "other".
  const stacks = buckets.map((b) => {
    const by = new Map<string, number>();
    for (const [agent, v] of b.agents) {
      const k = keys.has(agent) ? agent : "other";
      by.set(k, (by.get(k) ?? 0) + (metric === "cost" ? v.cost : v.total));
    }
    return series.map((s) => ({ ...s, value: by.get(s.key) ?? 0 }));
  });
  const totals = stacks.map((st) => st.reduce((n, s) => n + s.value, 0));
  const rangeTotals = series.map((s, i) => stacks.reduce((n, st) => n + st[i].value, 0));
  const avg = bucketAverage(buckets, granularity, (b) => (metric === "cost" ? b.cost : b.total));
  const { top, ticks } = niceScale(Math.max(...totals, avg ?? 0, 0));
  const n = buckets.length;
  const step = labelStep(n, granularity);
  // The data table under the chart, newest first, a page at a time.
  const tablePages = usePagination(n, TABLE_PAGE_SIZE, granularity);
  const avgLabel =
    avg === null
      ? null
      : `avg ${fmt(metric, avg)}/${g.unit}${granularity === "daily" ? "" : ` (full ${g.unit}s)`}`;

  return (
    <div>
      <div className="mb-5 flex flex-wrap-reverse items-center justify-between gap-3">
        <Legend
          items={[
            ...series.map((s, i) => ({ label: s.label, color: s.color, value: fmt(metric, rangeTotals[i]) })),
            ...(avgLabel ? [{ label: avgLabel, color: "var(--viz-ref)", line: true }] : []),
          ]}
        />
        <Segmented
          label="Group by"
          value={granularity}
          onChange={(k) => {
            setGranularity(k);
            setActive(null);
          }}
          options={(Object.keys(GRANULARITY) as Granularity[]).map((k) => ({
            key: k,
            label: GRANULARITY[k].label,
            disabled: !allowed.includes(k),
            title: allowed.includes(k) ? undefined : "Too few or too many columns for this period",
          }))}
        />
      </div>

      <div className="flex">
        {/* y axis */}
        <div className="relative mr-2 mt-2 h-60 w-12 shrink-0 text-right text-[11px] tabular-nums text-muted-soft">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 translate-y-1/2" style={{ bottom: `${(t / top) * 100}%` }}>
              {tickLabel(metric, t)}
            </span>
          ))}
        </div>

        {/* plot */}
        <div className="relative mt-2 h-60 min-w-0 flex-1" onMouseLeave={() => setActive(null)}>
          {ticks.map((t) => (
            <div
              key={t}
              className="absolute inset-x-0 h-px"
              style={{ bottom: `${(t / top) * 100}%`, background: t === 0 ? "var(--color-hairline)" : "var(--viz-grid)" }}
            />
          ))}
          <div className="absolute inset-0 flex">
            {buckets.map((b, i) => {
              const h = (totals[i] / top) * 100;
              const segs = stacks[i].filter((s) => s.value > 0);
              return (
                <button
                  key={b.key}
                  type="button"
                  aria-label={`${b.tipLabel}: ${fmt(metric, totals[i])}`}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className={`relative flex h-full flex-1 items-end justify-center outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                    active === i ? "bg-ink/[0.05]" : ""
                  }`}
                >
                  {h > 0 && (
                    <span
                      className="flex w-[64%] max-w-6 flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px]"
                      style={{ height: `max(${h}%, 2px)` }}
                    >
                      {segs.map((s) => (
                        <span key={s.key} className="min-h-0 w-full" style={{ flex: `${s.value} 1 0`, background: s.color }} />
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* reference line: the typical column */}
          {avg !== null && avg > 0 && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 z-10 h-0 border-t-[1.5px] border-dashed"
              style={{ bottom: `${(avg / top) * 100}%`, borderColor: "var(--viz-ref)" }}
            />
          )}

          {active !== null && (
            <Tooltip
              className={`top-1 ${ALIGN_CLASS[tipAlign(active, n)]}`}
              style={{ left: `${((active + { left: 1, center: 0.5, right: 0 }[tipAlign(active, n)]) / n) * 100}%` }}
            >
              <div className="mb-1 font-medium text-on-inverse">{buckets[active].tipLabel}</div>
              <TipRow label={metric === "cost" ? "total" : "tokens"} value={fmt(metric, totals[active])} />
              {stacks[active]
                .filter((s) => s.value > 0)
                .map((s) => (
                  <TipRow key={s.key} color={s.color} label={s.label} value={fmt(metric, s.value)} />
                ))}
              <div className="mt-1 text-[11px]">
                {buckets[active].sessions !== null
                  ? `${buckets[active].sessions} session${buckets[active].sessions === 1 ? "" : "s"}`
                  : `${buckets[active].activeDays} of ${buckets[active].days} days active`}{" "}
                · {formatCompact(buckets[active].total)} tokens
              </div>
            </Tooltip>
          )}
        </div>
      </div>

      {/* x axis: the latest bucket, then every `step` back; the first only if it has room */}
      <div className="relative ml-14 mt-1.5 h-4 text-[11px] text-muted-soft">
        {buckets.map((b, i) => {
          const fromEnd = n - 1 - i;
          const show = fromEnd % step === 0 || (i === 0 && (n - 1) % step >= Math.ceil(step / 2) + 1);
          if (!show) return null;
          // Phones get every other label once there are more than four.
          const thin = Math.ceil(n / step) > 4 && (fromEnd / step) % 2 === 1;
          return (
            <span
              key={b.key}
              className={`absolute whitespace-nowrap ${thin ? "hidden sm:block" : ""} ${
                i === n - 1 ? "-translate-x-full" : i === 0 ? "" : "-translate-x-1/2"
              }`}
              style={{ left: `${((i + (i === n - 1 ? 1 : i === 0 ? 0 : 0.5)) / n) * 100}%` }}
            >
              {b.axisLabel}
            </span>
          );
        })}
      </div>

      <details className="group/table mt-4 text-[12px] text-muted">
        <DetailsSummary>Show data table</DetailsSummary>
        <div className="mt-2 overflow-x-auto rounded-lg border border-hairline">
          <table className="w-full text-left tabular-nums">
            <thead className="bg-surface-soft text-muted">
              <tr>
                <th className="px-3 py-1.5 font-medium">{g.column}</th>
                {series.map((s) => (
                  <th key={s.key} className="px-3 py-1.5 text-right font-medium">{s.label}</th>
                ))}
                <th className="px-3 py-1.5 text-right font-medium">Total</th>
                <th className="px-3 py-1.5 text-right font-medium">
                  {granularity === "daily" ? "Sessions" : "Active days"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline-soft text-body">
              {tablePages.slice([...buckets.keys()].reverse()).map((i) => {
                const b = buckets[i];
                return (
                  <tr key={b.key}>
                    <td className="px-3 py-1">{b.tipLabel}</td>
                    {stacks[i].map((s) => (
                      <td key={s.key} className="px-3 py-1 text-right">{s.value ? fmt(metric, s.value) : "—"}</td>
                    ))}
                    <td className="px-3 py-1 text-right font-medium text-ink">{fmt(metric, totals[i])}</td>
                    <td className="px-3 py-1 text-right">{b.sessions ?? `${b.activeDays} / ${b.days}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pager pagination={tablePages} noun="rows" className="mt-2" />
      </details>
    </div>
  );
}

/* ── Horizontal bar list ────────────────────────────────────────────── */

export type BarRow = {
  key: string;
  label: string;
  value: number; // bar length
  valueLabel: string; // shown at the bar tip
  meta?: string; // secondary text under the label
  color?: string;
  note?: string; // replaces the bar (e.g. "no price")
  tip?: string[]; // extra tooltip lines
};

// With pageSize, long lists show a page at a time. Bars stay scaled to the
// largest row of the whole list, so pages compare with each other.
export function BarList({
  rows,
  mono = false,
  pageSize,
  noun,
}: {
  rows: BarRow[];
  mono?: boolean;
  pageSize?: number;
  noun?: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const pagination = usePagination(rows.length, pageSize ?? Math.max(rows.length, 1));
  const max = Math.max(...rows.map((r) => r.value), Number.EPSILON);
  return (
    <>
      <ul className="-mx-2" onMouseLeave={() => setActive(null)}>
        {pagination.slice(rows).map((r) => (
          <li
            key={r.key}
            tabIndex={0}
            onMouseEnter={() => setActive(r.key)}
            onFocus={() => setActive(r.key)}
            onBlur={() => setActive(null)}
            className={`relative grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto] items-center gap-x-3 rounded-md px-2 py-[7px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40 ${
              active === r.key ? "bg-ink/[0.04]" : ""
            }`}
          >
            <span className="min-w-0">
              <span className={`block truncate text-[13px] leading-tight text-body-strong ${mono ? "font-mono text-[12.5px]" : ""}`}>
                {r.label}
              </span>
              {r.meta && <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-muted-soft">{r.meta}</span>}
            </span>
            <span className="flex h-2 items-center">
              {r.note ? (
                <span className="rounded-md bg-surface-soft px-1.5 py-px text-[11px] font-medium text-muted">{r.note}</span>
              ) : (
                <span
                  // A 4px radius on a sliver draws a half-moon; small bars stay square-ish.
                  className={`h-2 ${r.value / max < 0.03 ? "rounded-r-[1px]" : "rounded-r-[4px]"}`}
                  style={{ width: `max(3px, ${(r.value / max) * 100}%)`, background: r.color ?? "var(--viz-bar)" }}
                />
              )}
            </span>
            <span className="min-w-[3.5rem] text-right text-[12.5px] font-medium tabular-nums text-ink">{r.valueLabel}</span>
            {active === r.key && r.tip && r.tip.length > 0 && (
              <Tooltip className="bottom-full right-2 mb-1">
                <div className="mb-0.5 font-medium text-on-inverse">{r.label}</div>
                {r.tip.map((t) => (
                  <div key={t}>{t}</div>
                ))}
              </Tooltip>
            )}
          </li>
        ))}
      </ul>
      <Pager pagination={pagination} noun={noun} className="mt-3" />
    </>
  );
}

/* ── 100% stacked bar (part-to-whole) ───────────────────────────────── */

export type Segment = { key: string; label: string; value: number; color: string; valueLabel: string; tip?: string };

export function ShareBar({ segments, height = "h-3.5" }: { segments: Segment[]; height?: string }) {
  const [active, setActive] = useState<string | null>(null);
  const total = segments.reduce((n, s) => n + s.value, 0);
  const shown = segments.filter((s) => s.value > 0);
  return (
    <div className="relative" onMouseLeave={() => setActive(null)}>
      <div className={`flex w-full gap-[2px] overflow-hidden rounded-[4px] ${height}`}>
        {shown.map((s) => (
          <span
            key={s.key}
            tabIndex={0}
            aria-label={`${s.label}: ${s.valueLabel} (${shareText(s.value, total, 1)})`}
            onMouseEnter={() => setActive(s.key)}
            onFocus={() => setActive(s.key)}
            onBlur={() => setActive(null)}
            className={`min-w-[3px] outline-none transition-opacity focus-visible:opacity-80 ${
              active && active !== s.key ? "opacity-60" : ""
            }`}
            style={{ flex: `${s.value} 1 0`, background: s.color }}
          />
        ))}
      </div>
      {active && (
        <Tooltip className="bottom-full left-0 mb-2">
          {shown
            .filter((s) => s.key === active)
            .map((s) => (
              <div key={s.key}>
                <TipRow color={s.color} label={s.label} value={s.valueLabel} />
                <div className="text-[11px]">
                  {shareText(s.value, total, 1)} of total{s.tip ? ` · ${s.tip}` : ""}
                </div>
              </div>
            ))}
        </Tooltip>
      )}
    </div>
  );
}

/* ── Tokens vs spend by token type ─────────────────────────────────── */

export const TOKEN_SERIES = [
  { key: "output", label: "Output", color: "var(--viz-tok-output)" },
  { key: "input", label: "Input", color: "var(--viz-tok-input)" },
  { key: "cacheWrite", label: "Cache write", color: "var(--viz-tok-cache-write)" },
  { key: "cacheRead", label: "Cache read", color: "var(--viz-tok-cache-read)" },
] as const;

type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };

// Two part-to-whole bars on one scale: what each token type is of the
// volume, and what it is of the bill. The gap between them is the story
// (cache reads are most of the tokens and a sliver of the spend).
export function TokenSpend({ tokens, spend }: { tokens: Tokens; spend: Tokens | null }) {
  const tokenTotal = TOKEN_SERIES.reduce((n, t) => n + tokens[t.key], 0);
  const spendTotal = spend ? TOKEN_SERIES.reduce((n, t) => n + spend[t.key], 0) : 0;
  const bars = [
    {
      key: "tokens",
      label: "Tokens",
      segments: TOKEN_SERIES.map((t) => ({
        key: t.key,
        label: t.label,
        value: tokens[t.key],
        color: t.color,
        valueLabel: `${formatCompact(tokens[t.key])} tokens`,
      })),
    },
    ...(spend
      ? [
          {
            key: "spend",
            label: "Spend",
            segments: TOKEN_SERIES.map((t) => ({
              key: t.key,
              label: t.label,
              value: spend[t.key],
              color: t.color,
              valueLabel: formatUSD(spend[t.key]),
            })),
          },
        ]
      : []),
  ];

  return (
    <div>
      <div className="space-y-3">
        {bars.map((b) => (
          <div key={b.key} className="flex items-center gap-3">
            <span className="w-12 shrink-0 text-[12px] font-medium text-muted">{b.label}</span>
            <div className="min-w-0 flex-1">
              <ShareBar segments={b.segments} height="h-5" />
            </div>
          </div>
        ))}
      </div>
      <table className="mt-5 w-full text-left text-[13px] tabular-nums">
        <thead className="text-[12px] text-muted-soft">
          <tr className="border-b border-hairline">
            <th className="py-1.5 pr-3 font-medium">Type</th>
            <th className="py-1.5 pr-3 text-right font-medium">Tokens</th>
            {spend && <th className="py-1.5 pr-3 text-right font-medium">Spend</th>}
            {spend && <th className="py-1.5 text-right font-medium">Cost</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline-soft">
          {TOKEN_SERIES.map((t) => (
            <tr key={t.key}>
              <td className="py-1.5 pr-3">
                <span className="flex items-center gap-2 text-body-strong">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: t.color }} />
                  {t.label}
                </span>
              </td>
              <td className="py-1.5 pr-3 text-right text-body">{shareText(tokens[t.key], tokenTotal, 1)}</td>
              {spend && (
                <td className="py-1.5 pr-3 text-right font-medium text-ink">{shareText(spend[t.key], spendTotal, 1)}</td>
              )}
              {spend && <td className="py-1.5 text-right text-muted">{formatUSD(spend[t.key])}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Activity calendar (heatmap) ───────────────────────────────────── */

const HEAT = ["var(--viz-heat-0)", "var(--viz-heat-1)", "var(--viz-heat-2)", "var(--viz-heat-3)", "var(--viz-heat-4)"];
const WEEKDAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

export function ActivityCalendar({
  days,
  metric,
  note,
}: {
  days: { date: string; value: number; sessions: number }[];
  metric: Metric;
  note?: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const cal = calendar(days);
  const r = rhythm(days);
  // When a year doesn't fit (phones), open on the latest weeks.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [days.length]);
  const sessionsOn = new Map(days.map((d) => [d.date, d.sessions]));
  const activeDays = days.filter((d) => d.value > 0).reverse();
  const dayPages = usePagination(activeDays.length, TABLE_PAGE_SIZE);
  const W = cal.weeks.length;
  // Short periods get bigger cells; a year stays legible and scrolls on phones.
  const cell = W <= 6 ? 28 : W <= 14 ? 24 : 14;
  const cols = { gridTemplateColumns: `repeat(${W}, minmax(8px, ${cell}px))` };

  const stats = [
    { label: "Active days", value: `${r.activeDays} of ${r.totalDays}`, sub: pctText(r.activeDays, r.totalDays) },
    { label: "Longest streak", value: `${r.longestStreak} day${r.longestStreak === 1 ? "" : "s"}`, sub: "active in a row" },
    {
      label: "Busiest weekday",
      value: r.busiestWeekday ? weekdayName(r.busiestWeekday.day) : "—",
      sub: r.busiestWeekday ? `avg ${fmt(metric, r.busiestWeekday.avg)} that day` : "",
    },
    {
      label: "Peak day",
      value: r.peak ? shortDate(r.peak.date) : "—",
      sub: r.peak ? fmt(metric, r.peak.value) : "",
    },
  ];

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
      {/* a short period's calendar keeps its size; the stats sit right beside it */}
      <div className={`min-w-0 ${W > 14 ? "flex-1" : ""}`}>
        <div ref={scroller} className="overflow-x-auto pb-1">
          <div className="inline-flex min-w-0 gap-2">
            {/* weekday labels */}
            <div className="grid shrink-0 grid-rows-[16px_repeat(7,minmax(0,1fr))] gap-[3px] pr-1 text-[10px] leading-none text-muted-soft">
              <span />
              {WEEKDAY_LABELS.map((l, i) => (
                <span key={i} className="flex items-center">
                  {l}
                </span>
              ))}
            </div>
            <div className="min-w-0">
              {/* month labels */}
              <div className="grid h-4 gap-[3px] text-[10px] leading-none text-muted-soft" style={cols}>
                {cal.months.map((m) => (
                  <span key={m.week} className="whitespace-nowrap" style={{ gridColumnStart: m.week + 1, gridRowStart: 1 }}>
                    {m.label}
                    {/* phone-width columns are too narrow for "Jan 2026" */}
                    {m.year && <span className="hidden sm:inline"> {m.year}</span>}
                  </span>
                ))}
              </div>
              <div
                role="img"
                aria-label={`Daily ${metric === "cost" ? "spend" : "tokens"}: active ${r.activeDays} of ${r.totalDays} days${
                  r.peak ? `, peak ${shortDate(r.peak.date)} at ${fmt(metric, r.peak.value)}` : ""
                }`}
                className="mt-[3px] grid grid-flow-col grid-rows-7 gap-[3px]"
                style={cols}
                onMouseLeave={() => setActive(null)}
              >
                {cal.weeks.flatMap((week, w) =>
                  week.map((c, d) =>
                    c ? (
                      <span
                        key={c.date}
                        onMouseEnter={() => setActive(c.date)}
                        className={`relative aspect-square rounded-[3px] ${
                          active === c.date ? "outline outline-2 outline-offset-1 outline-ink/40" : ""
                        }`}
                        style={{ background: HEAT[c.level] }}
                      >
                        {active === c.date && (
                          <Tooltip
                            className={`bottom-full mb-2 ${ALIGN_CLASS[tipAlign(w, W)]}`}
                            style={{ left: { left: "0", center: "50%", right: "100%" }[tipAlign(w, W)] }}
                          >
                            <div className="mb-0.5 font-medium text-on-inverse">{shortDate(c.date, true)}</div>
                            {c.value > 0 ? (
                              <>
                                <TipRow color={HEAT[c.level]} label={metric === "cost" ? "spend" : "tokens"} value={fmt(metric, c.value)} />
                                <div className="text-[11px]">
                                  {sessionsOn.get(c.date) ?? 0} session{sessionsOn.get(c.date) === 1 ? "" : "s"}
                                </div>
                              </>
                            ) : (
                              <div>No usage</div>
                            )}
                          </Tooltip>
                        )}
                      </span>
                    ) : (
                      <span key={`${w}-${d}`} aria-hidden />
                    ),
                  ),
                )}
              </div>
            </div>
          </div>
        </div>

        {/* legend: the quartile steps and where each one ends */}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-soft">
          <span className="flex items-center gap-1">
            Less
            {HEAT.map((c, i) => (
              <span key={i} className="h-2.5 w-2.5 rounded-[2px]" style={{ background: c }} />
            ))}
            More
          </span>
          {cal.levelMax.slice(1).some((v) => v > 0) && (
            <span className="tabular-nums">
              Steps are quartiles of active days, up to{" "}
              {cal.levelMax
                .slice(1)
                .filter((v) => v > 0)
                .map((v) => fmt(metric, v))
                .join(" · ")}
            </span>
          )}
        </div>
          {note && <p className="mt-1 text-[11px] text-muted-soft">{note}</p>}
        <details className="group/table mt-4 text-[12px] text-muted">
          <DetailsSummary>Show active days</DetailsSummary>
          <div className="mt-2 max-w-md overflow-x-auto rounded-lg border border-hairline">
            <table className="w-full text-left tabular-nums">
              <thead className="bg-surface-soft text-muted">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Day</th>
                  <th className="px-3 py-1.5 text-right font-medium">{metric === "cost" ? "Spend" : "Tokens"}</th>
                  <th className="px-3 py-1.5 text-right font-medium">Sessions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline-soft text-body">
                {dayPages
                  .slice(activeDays)
                  .map((d) => (
                    <tr key={d.date}>
                      <td className="px-3 py-1">{shortDate(d.date, true)}</td>
                      <td className="px-3 py-1 text-right font-medium text-ink">{fmt(metric, d.value)}</td>
                      <td className="px-3 py-1 text-right">{d.sessions}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <Pager pagination={dayPages} noun="days" className="mt-2 max-w-md" />
        </details>
      </div>

      {/* a short period's calendar is narrow, so its stats get the rest of the row */}
      <div
        className={`shrink-0 border-t border-hairline-soft pt-4 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0 ${
          W > 14 ? "lg:w-[360px]" : "lg:min-w-0 lg:flex-1"
        }`}
      >
        <dl className={`grid grid-cols-2 gap-x-6 gap-y-4 ${W > 14 ? "" : "xl:grid-cols-4"}`}>
          {stats.map((s) => (
            <div key={s.label} className="min-w-0">
              <dt className="text-[12px] text-muted">{s.label}</dt>
              <dd className="truncate text-[16px] font-semibold text-ink">{s.value}</dd>
              {s.sub && <dd className="truncate text-[12px] text-muted">{s.sub}</dd>}
            </div>
          ))}
        </dl>
        <WeekdayProfile values={r.byWeekday} busiest={r.busiestWeekday?.day ?? null} metric={metric} />
      </div>
    </div>
  );
}

// The average day for each weekday: a single series, so one color, with
// the busiest day's value printed.
function WeekdayProfile({ values, busiest, metric }: { values: number[]; busiest: number | null; metric: Metric }) {
  const max = Math.max(...values, Number.EPSILON);
  return (
    <figure className="mt-5 max-w-sm">
      <figcaption className="mb-2 text-[12px] text-muted">Average day, by weekday</figcaption>
      <div className="flex h-16 gap-1.5">
        {values.map((v, d) => (
          <div key={d} className="flex flex-1 flex-col" title={`${weekdayName(d)}: avg ${fmt(metric, v)}`}>
            <span className="h-4 whitespace-nowrap text-center text-[10px] font-medium tabular-nums text-body-strong">
              {d === busiest ? fmt(metric, v) : ""}
            </span>
            <span className="relative flex-1">
              <span
                className="absolute inset-x-0 bottom-0 rounded-t-[3px]"
                style={{ height: `max(${(v / max) * 100}%, ${v > 0 ? 2 : 1}px)`, background: v > 0 ? "var(--viz-bar)" : "var(--color-hairline)" }}
              />
            </span>
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1.5 text-[10.5px] text-muted-soft">
        {values.map((_, d) => (
          <span key={d} className="flex-1 text-center">
            {weekdayName(d).slice(0, 1)}
          </span>
        ))}
      </div>
    </figure>
  );
}

function pctText(part: number, whole: number) {
  return whole ? `${Math.round(pct(part, whole))}%` : "";
}

/* ── Session distribution: two histograms on one log axis ─────────── */

// Bin edges as axis text: "$0.3", "$10", "30K".
function edgeLabel(metric: Metric, v: number): string {
  if (metric === "tokens") return formatCompact(v);
  return v >= 1 ? `$${formatCompact(v)}` : `$${v}`;
}

// Small multiples sharing one x axis: how many sessions fall in each cost
// band, and how much of the spend each band carries. Two measures, two
// plots — never two y-scales on one.
export function SessionDistribution({ dist, metric }: { dist: Distribution; metric: Metric }) {
  const [active, setActive] = useState<number | null>(null);
  const n = dist.bins.length;
  const maxCount = Math.max(...dist.bins.map((b) => b.count), 1);
  const maxSum = Math.max(...dist.bins.map((b) => b.sum), Number.EPSILON);
  const noun = metric === "cost" ? "spend" : "tokens";
  const rows = [
    {
      key: "count",
      label: "Sessions",
      color: "var(--viz-other)",
      height: (b: Distribution["bins"][number]) => b.count / maxCount,
      cap: (b: Distribution["bins"][number]) => (b.count ? formatNumber(b.count) : ""),
    },
    {
      key: "sum",
      label: `Share of ${noun}`,
      color: "var(--viz-bar)",
      height: (b: Distribution["bins"][number]) => b.sum / maxSum,
      cap: (b: Distribution["bins"][number]) => (b.sum ? shareText(b.sum, dist.sum) : ""),
    },
  ];
  const range = (b: Distribution["bins"][number]) => `${edgeLabel(metric, b.lo)}–${edgeLabel(metric, b.hi)}`;

  return (
    <div>
      <dl className="mb-5 grid grid-cols-3 gap-3">
        {[
          { label: "Median", value: fmt(metric, dist.median) },
          { label: "90th percentile", value: fmt(metric, dist.p90) },
          { label: "Largest", value: fmt(metric, dist.max) },
        ].map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className="text-[12px] text-muted-soft">{s.label}</dt>
            <dd className="truncate text-[17px] font-semibold text-ink">{s.value}</dd>
          </div>
        ))}
      </dl>

      <div className="relative" onMouseLeave={() => setActive(null)}>
        {rows.map((row) => (
          <div key={row.key} className="mb-3 flex gap-2">
            <span className="w-16 shrink-0 pt-4 text-[11px] font-medium leading-tight text-muted">{row.label}</span>
            <div className="relative flex h-24 min-w-0 flex-1 items-end gap-[2px] border-b border-hairline">
              {dist.bins.map((b, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`${range(b)}: ${b.count} sessions, ${shareText(b.sum, dist.sum)} of ${noun}`}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className={`relative flex h-full min-w-0 flex-1 flex-col items-center justify-end outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                    active === i ? "bg-ink/[0.05]" : ""
                  }`}
                >
                  <span
                    // "<1%" caps crowd each other on phones; the tooltip and the bars still carry them.
                    className={`mb-0.5 text-[10px] font-medium tabular-nums text-body-strong ${
                      n > 7 && row.cap(b).startsWith("<") ? "hidden sm:inline" : ""
                    }`}
                  >
                    {row.cap(b)}
                  </span>
                  {row.height(b) > 0 && (
                    <span
                      className="w-full rounded-t-[4px]"
                      style={{ height: `max(calc((100% - 14px) * ${row.height(b)}), 2px)`, background: row.color }}
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        ))}

        {/* x axis: bin edges, decades always, the 3s from sm up */}
        <div className="relative ml-[72px] h-4 text-[10px] tabular-nums text-muted-soft">
          {[dist.bins[0].lo, ...dist.bins.map((b) => b.hi)].map((edge, i) => {
            const decade = Number.isInteger(Math.log10(edge));
            return (
              <span
                key={edge}
                className={`absolute -translate-x-1/2 whitespace-nowrap ${decade || n <= 6 ? "" : "hidden sm:block"}`}
                style={{ left: `${(i / n) * 100}%` }}
              >
                {edgeLabel(metric, edge)}
              </span>
            );
          })}
        </div>

        {active !== null && (
          <Tooltip
            className={`top-0 ${ALIGN_CLASS[tipAlign(active, n)]}`}
            style={{
              left: `calc(72px + (100% - 72px) * ${(active + { left: 1, center: 0.5, right: 0 }[tipAlign(active, n)]) / n})`,
            }}
          >
            <div className="mb-1 font-medium text-on-inverse">{range(dist.bins[active])}</div>
            <TipRow
              color="var(--viz-other)"
              label={`sessions (${shareText(dist.bins[active].count, dist.count)})`}
              value={formatNumber(dist.bins[active].count)}
            />
            <TipRow
              color="var(--viz-bar)"
              label={`${noun} (${shareText(dist.bins[active].sum, dist.sum)})`}
              value={fmt(metric, dist.bins[active].sum)}
            />
          </Tooltip>
        )}
      </div>

      {dist.top && (
        <p className="mt-4 text-[13px] leading-[1.55] text-body">
          The top 10% of sessions ({formatNumber(dist.top.n)} of {formatNumber(dist.count)}) account for{" "}
          <span className="font-semibold text-ink">{Math.round(dist.top.share * 100)}%</span> of {noun}.
        </p>
      )}
    </div>
  );
}
