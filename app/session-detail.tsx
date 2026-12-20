"use client";

// Everything about one session: what it was, what it cost, and the exact
// command to pick it back up (on its own model or another one).

import { useState } from "react";
import { resumeCommandFor } from "@/lib/agents/commands";
import { AGENTS } from "@/lib/agents/types";
import type { SessionSummary } from "@/lib/sessions";
import { buildCommand, contextFit, type FitVerdict, type ModelInfo } from "@/lib/models";
import { findModelForUsage } from "@/lib/profile-store";
import {
  formatBytes,
  formatCompact,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatUSD,
  relativeTime,
} from "@/lib/format";
import { contextCost, type ModelPrice } from "@/lib/usage/types";
import { agentColor } from "./components/agent-colors";
import { BranchIcon, FolderIcon, XIcon } from "./components/icons";
import { Badge, cx, Swatch } from "./components/ui";
import { CopyButton } from "./components/ui-client";

// Prices per model usage id, from ccusage (null = ccusage has no price).
export type PriceTable = Record<string, ModelPrice | null>;

// A session's cost: a number, null (ccusage has no price for its models),
// "loading" while ccusage runs, or "unavailable" when it can't.
export type CostState = number | null | "loading" | "unavailable";

// Friendly label for the model that ran most of this session.
export function modelLabel(s: SessionSummary, models: ModelInfo[]): string | null {
  if (!s.primaryModel) return null;
  return findModelForUsage(models, s.primaryModel)?.label ?? s.primaryModel;
}

export function costText(c: CostState): string {
  if (c === "loading") return "…";
  if (c === "unavailable" || c === null) return "—";
  return formatUSD(c);
}

export function SessionDetail({
  session,
  models,
  prices,
  cost,
  now,
  onClose,
}: {
  session: SessionSummary;
  models: ModelInfo[];
  prices: PriceTable;
  cost: CostState;
  now: number;
  onClose?: () => void;
}) {
  const s = session;
  const agent = AGENTS[s.agent];
  const started = s.firstTimestamp ? Date.parse(s.firstTimestamp) : null;
  const ended = s.lastTimestamp ? Date.parse(s.lastTimestamp) : s.modifiedAt;
  const tokens = s.tokens.input + s.tokens.output + s.tokens.cacheRead + s.tokens.cacheWrite;
  const topTools = Object.entries(s.tools)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6);
  const model = modelLabel(s, models);

  const stats: { label: string; value: string; title?: string }[] = [
    {
      label: "Cost",
      value: costText(cost),
      title:
        cost === null
          ? "ccusage has no price for this session's models"
          : cost === "unavailable"
            ? "ccusage isn't available, so costs aren't shown"
            : "All-time cost from ccusage",
    },
    { label: "Tokens", value: formatCompact(tokens), title: `${formatNumber(tokens)} tokens, subagents included` },
    { label: "Messages", value: formatNumber(s.messageCount) },
    { label: "Context", value: s.contextTokens ? `~${formatCompact(s.contextTokens)}` : "—", title: "Approximate size of the live thread" },
    { label: "Tool calls", value: formatNumber(s.toolCalls) },
    { label: "Duration", value: started ? formatDuration(ended - started) : "—", title: "First to last message" },
  ];

  return (
    <div className="flex min-h-full flex-col">
      {/* header */}
      <div className="border-b border-hairline px-5 pb-4 pt-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-muted">
            <Swatch color={agentColor(s.agent)} />
            <span className="shrink-0">{agent.label}</span>
            <span aria-hidden>·</span>
            <span className="truncate">{s.projectName}</span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1.5 rounded-md p-1.5 text-muted hover:bg-surface-soft hover:text-ink"
            >
              <XIcon size={16} />
            </button>
          )}
        </div>
        <h2 className="mt-2 break-words text-[17px] font-semibold leading-snug tracking-[-0.01em] text-ink [overflow-wrap:anywhere]">
          {s.title ?? s.firstPrompt ?? "Untitled session"}
        </h2>
        <p className="mt-1 text-[12.5px] text-muted">
          Last active {relativeTime(s.modifiedAt, now)} · {formatDateTime(s.modifiedAt)}
        </p>
      </div>

      {/* numbers */}
      <dl className="grid grid-cols-3 border-b border-hairline">
        {stats.map((st, i) => (
          <div
            key={st.label}
            title={st.title}
            className={cx("min-w-0 px-5 py-3", i % 3 !== 0 && "border-l border-hairline-soft", i >= 3 && "border-t border-hairline-soft")}
          >
            <dt className="text-[11.5px] text-muted">{st.label}</dt>
            <dd className="mt-0.5 truncate text-[15px] font-semibold tabular-nums text-ink">{st.value}</dd>
          </div>
        ))}
      </dl>

      <div className="flex-1 space-y-6 px-5 py-5">
        {/* resume */}
        <section>
          {agent.capabilities.crossModel ? (
            <CrossModelResume key={`${s.agent}:${s.id}`} session={s} models={models} prices={prices} />
          ) : (
            <NativeResume key={`${s.agent}:${s.id}`} session={s} />
          )}
        </section>

        {/* prompts */}
        {(s.firstPrompt || s.lastPrompt) && (
          <section>
            <SectionHeading>Prompts</SectionHeading>
            <div className="space-y-2">
              {s.firstPrompt && <Prompt label="First" text={s.firstPrompt} />}
              {s.lastPrompt && s.lastPrompt !== s.firstPrompt && <Prompt label="Latest" text={s.lastPrompt} />}
            </div>
          </section>
        )}

        {/* details */}
        <section>
          <SectionHeading>Details</SectionHeading>
          <dl className="divide-y divide-hairline-soft rounded-lg border border-hairline text-[12.5px]">
            <Row label="Project">
              <span className="flex min-w-0 items-center gap-1.5">
                <FolderIcon size={13} className="text-muted" />
                <span className="shrink-0 text-body-strong">{s.projectName}</span>
                {s.projectPath !== s.projectRoot && (
                  <span className="truncate text-muted" title={s.projectRoot}>
                    in a {s.worktrees.length ? "worktree" : "subfolder"}
                  </span>
                )}
              </span>
            </Row>
            <Row label="Folder">
              <span className="truncate font-mono text-[12px] text-body-strong" title={s.projectPath}>
                {s.projectPath}
              </span>
            </Row>
            {s.branches.length > 0 && (
              <Row label={s.branches.length > 1 ? "Branches" : "Branch"}>
                <NameList icon names={[...s.branches].reverse()} latest={s.gitBranch} />
              </Row>
            )}
            {s.worktrees.length > 0 && (
              <Row label={s.worktrees.length > 1 ? "Worktrees" : "Worktree"}>
                <NameList names={[...s.worktrees].reverse()} latest={s.worktrees.at(-1) ?? null} />
              </Row>
            )}
            {model && (
              <Row label="Model">
                <span className="truncate text-body-strong">{model}</span>
                {Object.keys(s.models).length > 1 && (
                  <span className="shrink-0 text-muted">+{Object.keys(s.models).length - 1} more</span>
                )}
              </Row>
            )}
            {started && <Row label="Started">{formatDateTime(started)}</Row>}
            {s.subagentCount > 0 && <Row label="Subagents">{formatNumber(s.subagentCount)}</Row>}
            <Row label="Session ID">
              <span className="truncate font-mono text-[12px] text-body-strong">{s.id}</span>
              <CopyButton
                text={s.id}
                iconOnly
                label="Copy session ID"
                message="Session ID copied"
                className="ml-auto shrink-0 rounded p-1 text-muted hover:bg-surface-soft hover:text-ink"
              />
            </Row>
            <Row label="On disk">
              {formatBytes(s.sizeBytes)}
              {s.version && <span className="text-muted">· {agent.label} {s.version}</span>}
            </Row>
          </dl>
          {topTools.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {topTools.map(([tool, n]) => (
                <Badge key={tool} tone="outline" className="font-mono">
                  {tool} <span className="text-muted-soft">{formatNumber(n)}</span>
                </Badge>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function SectionHeading({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-3">
      <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-muted">{children}</h3>
      {aside}
    </div>
  );
}

// Branches or worktrees, most recent first; it is marked when there are
// several, since a session can move between them.
function NameList({ names, latest, icon }: { names: string[]; latest: string | null; icon?: boolean }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
      {names.map((n) => (
        <span key={n} className="flex min-w-0 items-center gap-1.5">
          {icon && <BranchIcon size={13} className="shrink-0 text-muted" />}
          <span className="truncate font-mono text-[12px] text-body-strong">{n}</span>
          {names.length > 1 && n === latest && <span className="shrink-0 text-[11px] text-muted">latest</span>}
        </span>
      ))}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <dt className="w-20 shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1.5 text-body-strong">{children}</dd>
    </div>
  );
}

function Prompt({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 280;
  return (
    <figure className="rounded-lg bg-surface-soft px-3 py-2.5">
      <figcaption className="mb-1 text-[11px] font-medium text-muted">{label}</figcaption>
      <blockquote
        className={cx(
          "whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-body-strong [overflow-wrap:anywhere]",
          long && !open && "line-clamp-4",
        )}
      >
        {text}
      </blockquote>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-[12px] font-medium text-muted hover:text-ink">
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </figure>
  );
}

/* ── Resume controls ────────────────────────────────────────────────── */

const FIT: Record<FitVerdict, { dot: string; text: string; label: string }> = {
  fits: { dot: "bg-success", text: "text-success", label: "Fits context" },
  tight: { dot: "bg-warning", text: "text-warning", label: "Tight fit" },
  overflow: { dot: "bg-error", text: "text-error", label: "Exceeds window" },
  unknown: { dot: "bg-muted-soft", text: "text-muted", label: "Size unknown" },
};

// A registry model's price: its own (e.g. local = free) or ccusage's.
// undefined = not looked up; null = ccusage has no price.
function priceOf(m: ModelInfo, prices: PriceTable): ModelPrice | null | undefined {
  if (m.pricing) return m.pricing;
  let found: ModelPrice | null | undefined;
  for (const id of [m.launchModel, ...m.usageIds]) {
    const p = prices[id];
    if (p) return p;
    if (p === null) found = null;
  }
  return found;
}

const isFree = (p: ModelPrice) => p.input + p.output + p.cacheRead + p.cacheWrite === 0;

export function CommandBlock({
  command,
  message = "Command copied",
  copy = true,
}: {
  command: string;
  message?: string;
  copy?: boolean; // false when the page has its own copy action
}) {
  return (
    <div className="flex items-start gap-2 rounded-lg bg-terminal py-2 pl-3 pr-2 dark:ring-1 dark:ring-hairline">
      <span className="select-none pt-[3px] font-mono text-[12px] leading-[1.6] text-prompt">❯</span>
      <code className="terminal-scroll min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap py-[3px] [overflow-wrap:anywhere] font-mono text-[12px] leading-[1.6] text-on-inverse">
        {command}
      </code>
      {copy && (
        <CopyButton
          text={command}
          message={message}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-terminal-raised px-2 py-1 text-[12px] font-medium text-on-inverse transition-colors hover:bg-terminal-raised/70"
        />
      )}
    </div>
  );
}

function ForkToggle({ fork, onChange }: { fork: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer select-none items-center gap-1.5 text-[12px] text-muted hover:text-ink" title="Branch into a new session and keep this one as it is">
      <input type="checkbox" checked={fork} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--color-ink)]" />
      Fork
    </label>
  );
}

/* What resuming costs: every turn re-sends the whole thread, so its size
   times the model's per-token price is the cost of continuing. */
function CostHint({
  session,
  target,
  current,
  prices,
}: {
  session: SessionSummary;
  target: ModelInfo;
  current: ModelInfo | null; // the session's model, if it is in the registry
  prices: PriceTable;
}) {
  const ctx = session.contextTokens;
  if (!ctx) return null;
  const p = priceOf(target, prices);
  if (p === undefined) return null;
  if (p === null) return <Hint>No price for {target.label} in ccusage&rsquo;s table, so no cost estimate.</Hint>;
  if (isFree(p)) return <Hint>Runs locally: no API cost to continue.</Hint>;

  // A session model outside the registry still has a ccusage price.
  const switching = current ? current.id !== target.id : true;
  const currentLabel = current?.label ?? session.primaryModel;
  const currentPrice = current ? priceOf(current, prices) : session.primaryModel ? prices[session.primaryModel] : undefined;
  const size = `~${formatCompact(ctx)} tokens`;
  if (!switching) {
    return (
      <Hint>
        Each turn re-reads {size} of context: <b>≈ {formatUSD(contextCost(ctx, p, true))}</b> with a warm cache,{" "}
        ≈ {formatUSD(contextCost(ctx, p, false))} once it expires.
      </Hint>
    );
  }
  return (
    <Hint>
      Switching re-sends {size} uncached: <b>≈ {formatUSD(contextCost(ctx, p, false))}</b> for the first turn on {target.label}, then ≈{" "}
      {formatUSD(contextCost(ctx, p, true))}/turn.
      {currentLabel && currentPrice && !isFree(currentPrice) && (
        <> Staying on {currentLabel}: ≈ {formatUSD(contextCost(ctx, currentPrice, true))}/turn.</>
      )}
    </Hint>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 text-[12px] leading-[1.55] text-muted [&_b]:font-semibold [&_b]:text-body-strong">{children}</p>;
}

const selectCls =
  "h-8 min-w-0 rounded-lg border border-hairline bg-surface px-2 text-[13px] font-medium text-ink shadow-card focus:border-ink/40 focus:outline-none focus:ring-[3px] focus:ring-ink/10";

/* Cross-model resume: pick a model, see the exact copyable command for
   continuing (or forking) the session on it, with a context-fit guard and
   a cost estimate. */
function CrossModelResume({ session, models, prices }: { session: SessionSummary; models: ModelInfo[]; prices: PriceTable }) {
  const sessionModel = findModelForUsage(models, session.primaryModel) ?? null;
  // null until the user picks; follows the session's own model otherwise
  // (custom profiles can appear after hydration).
  const [chosenId, setModelId] = useState<string | null>(null);
  const [fork, setFork] = useState(false);

  const model = models.find((m) => m.id === chosenId) ?? sessionModel ?? models[0];
  const command = buildCommand({ model, cwd: session.projectPath, sessionId: session.id, fork });
  const fit = contextFit(session.contextTokens, model);
  const fitStyle = FIT[fit];
  const switching = sessionModel ? model.id !== sessionModel.id : false;

  return (
    <div>
      <SectionHeading aside={<ForkToggle fork={fork} onChange={setFork} />}>Resume</SectionHeading>
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted">
          Continue on
          <select value={model.id} onChange={(e) => setModelId(e.target.value)} className={selectCls}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
                {m.id === sessionModel?.id ? " (current)" : ""}
              </option>
            ))}
          </select>
        </label>
        <span
          className={cx("flex items-center gap-1.5 text-[12px] font-medium", fitStyle.text)}
          title={
            session.contextTokens
              ? `Thread ≈ ${formatCompact(session.contextTokens)} tokens · ${model.label} window ${formatCompact(model.contextWindow)}`
              : "Context size unknown"
          }
        >
          <span className={cx("h-1.5 w-1.5 rounded-full", fitStyle.dot)} />
          {fitStyle.label}
        </span>
      </div>

      <CommandBlock command={command} message="Resume command copied" />

      {switching && fit === "overflow" ? (
        <p className="mt-2 text-[12px] leading-[1.55] text-error">
          This thread (~{formatCompact(session.contextTokens)} tokens) is larger than {model.label}&rsquo;s{" "}
          {formatCompact(model.contextWindow)} window, so it likely won&rsquo;t load. Try a larger-context model.
        </p>
      ) : (
        <CostHint session={session} target={model} current={sessionModel} prices={prices} />
      )}
    </div>
  );
}

/* Agents without cross-model support resume in their own CLI. */
function NativeResume({ session }: { session: SessionSummary }) {
  const caps = AGENTS[session.agent].capabilities;
  const [fork, setFork] = useState(false);
  const command = resumeCommandFor(session, { fork: caps.fork && fork });

  if (!caps.resume || !command) {
    return (
      <>
        <SectionHeading>Resume</SectionHeading>
        <p className="rounded-lg bg-surface-soft px-3 py-2.5 text-[12.5px] leading-[1.55] text-muted">
        Browse only: {AGENTS[session.agent].label} sessions can&rsquo;t be reopened from a shell.
        </p>
      </>
    );
  }
  return (
    <div>
      <SectionHeading aside={caps.fork && <ForkToggle fork={fork} onChange={setFork} />}>
        Resume in {AGENTS[session.agent].label}
      </SectionHeading>
      <CommandBlock command={command} message="Resume command copied" />
    </div>
  );
}
