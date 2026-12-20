"use client";

// The Sessions page: filters on the left, every session as one scannable
// row in the middle (newest first, grouped by when it ran), and the selected
// session's details and resume command on the right. Below xl the details
// open in a side sheet; below lg the filters become two selects.

import { useEffect, useMemo, useRef, useState } from "react";
import { branchSummary } from "@/lib/agents/branches";
import { resumeCommandFor } from "@/lib/agents/commands";
import type { DetectedAgent } from "@/lib/agents/detect";
import { AGENTS, type AgentId } from "@/lib/agents/types";
import { formatNumber, formatUSD, relativeTime } from "@/lib/format";
import type { ModelInfo } from "@/lib/models";
import { allUserModels, K_CUSTOM, K_OVR, useStoredJSON, type Override } from "@/lib/profile-store";
import type { ProjectGroup, SessionCosts, SessionSummary } from "@/lib/sessions";
import { highlight, parseQuery, searchable, type MessageHit } from "@/lib/search/match";
import type { MessageSearchResult } from "@/lib/search/messages";
import { sessionCostKey } from "@/lib/usage/types";
import { agentColor } from "./components/agent-colors";
import { BranchIcon, SearchIcon, TerminalIcon, XIcon } from "./components/icons";
import { buttonClass, cx, EmptyState, Kbd, Swatch } from "./components/ui";
import { Pager, usePagination } from "./components/pager";
import { copyText, CopyButton, Segmented, Sheet } from "./components/ui-client";
import { costText, SessionDetail, type CostState, type PriceTable } from "./session-detail";
import { Welcome } from "./welcome";

type Sort = "recent" | "cost";
export type BrowserState = { project: string | null; agent: AgentId | null; q: string; s: string | null; sort: Sort };

const keyOf = (s: SessionSummary) => `${s.agent}:${s.id}`;
const rowId = (key: string) => `session-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
const WIDE = "(min-width: 1280px)"; // xl: the details pane is on screen
const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 250; // wait for typing to pause before searching messages

// The latest message search, for the query it answered.
type MessageSearch =
  | { q: string; ok: true; hits: Map<string, MessageHit>; count: number; truncated: boolean }
  | { q: string; ok: false; error: string };

function matches(s: SessionSummary, terms: string[]): boolean {
  if (!terms.length) return true;
  const hay = [s.title, s.firstPrompt, s.lastPrompt, s.id, ...s.branches, ...s.worktrees, AGENTS[s.agent].label, s.projectName, s.projectPath]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return terms.every((t) => hay.includes(t));
}

// "Today", "Yesterday", "Previous 7 days", "Previous 30 days", then months.
function recencyLabel(ms: number, now: number): string {
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const DAY = 86_400_000;
  if (ms >= today) return "Today";
  if (ms >= today - DAY) return "Yesterday";
  if (ms >= today - 6 * DAY) return "Previous 7 days";
  if (ms >= today - 29 * DAY) return "Previous 30 days";
  return new Date(ms).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

// Projects in different folders can share a name (worktrees, clones). Label
// each with the shortest tail of its path that no other project shares.
function projectLabels(groups: ProjectGroup[]): Map<string, string> {
  const parts = new Map(groups.map((g) => [g.projectPath, g.projectPath.split(/[\\/]/).filter(Boolean)]));
  const labels = new Map<string, string>();
  for (const g of groups) {
    const mine = parts.get(g.projectPath)!;
    let n = 1;
    const tail = (p: string[], k: number) => p.slice(-k).join("/");
    while (
      n < mine.length &&
      groups.some((o) => o.projectPath !== g.projectPath && o.projectName === g.projectName && tail(parts.get(o.projectPath)!, n) === tail(mine, n))
    ) {
      n++;
    }
    labels.set(g.projectPath, n === 1 ? g.projectName : tail(mine, n));
  }
  return labels;
}

function countBy<T>(items: T[], key: (t: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of items) m.set(key(t), (m.get(key(t)) ?? 0) + 1);
  return m;
}

export function SessionBrowser({
  groups,
  agents,
  prices,
  costs,
  now,
  initial,
}: {
  groups: ProjectGroup[];
  agents: DetectedAgent[];
  prices: PriceTable;
  costs: Promise<SessionCosts | null>;
  now: number;
  initial: BrowserState;
}) {
  const [query, setQuery] = useState(initial.q);
  const [project, setProject] = useState(initial.project);
  const [agent, setAgent] = useState(initial.agent);
  const [selected, setSelected] = useState(initial.s);
  const [sort, setSort] = useState<Sort>(initial.sort);
  const [sheetOpen, setSheetOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  // Built-in registry + the user's custom/edited profiles (localStorage), so
  // the continue-on picker matches the Launch page.
  const [overrides] = useStoredJSON<Record<string, Override>>(K_OVR, {});
  const [custom] = useStoredJSON<ModelInfo[]>(K_CUSTOM, []);
  const models = useMemo(() => allUserModels(overrides, custom), [overrides, custom]);

  // Costs stream in after the list renders (ccusage takes a moment).
  // undefined = still loading; null = ccusage unavailable.
  const [costMap, setCostMap] = useState<SessionCosts | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    costs.then(
      (c) => live && setCostMap(c),
      () => live && setCostMap(null),
    );
    return () => {
      live = false;
    };
  }, [costs]);
  const costOf = (s: SessionSummary): CostState =>
    costMap === undefined ? "loading" : costMap === null ? "unavailable" : (costMap[sessionCostKey(s)] ?? null);

  // Message search runs on the server once typing pauses. Results are kept
  // with the query they answered, so a stale answer is never shown.
  const q = query.trim();
  const [messageSearch, setMessageSearch] = useState<MessageSearch | null>(null);
  useEffect(() => {
    if (!searchable(q)) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then(async (res) => {
          const body = await res.json();
          if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
          return body as MessageSearchResult;
        })
        .then((r) =>
          setMessageSearch({
            q,
            ok: true,
            hits: new Map(r.hits.map((h) => [`${h.agent}:${h.id}`, h])),
            count: r.hits.length,
            truncated: r.truncated,
          }),
        )
        .catch((e: unknown) => {
          if (!ctrl.signal.aborted) setMessageSearch({ q, ok: false, error: e instanceof Error ? e.message : String(e) });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q]);
  const messageResult = messageSearch?.q === q ? messageSearch : null;
  const messagesLoading = searchable(q) && !messageResult;
  const hits = messageResult?.ok ? messageResult.hits : null;
  const highlightTerms = useMemo(() => parseQuery(q), [q]);

  const labels = useMemo(() => projectLabels(groups), [groups]);
  const all = useMemo(
    () => groups.flatMap((g) => g.sessions).sort((a, b) => b.modifiedAt - a.modifiedAt || keyOf(a).localeCompare(keyOf(b))),
    [groups],
  );
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const byQuery = all.filter((s) => matches(s, terms) || !!hits?.has(keyOf(s)));
  // Facet counts: each filter's counts apply every other filter.
  const projectCounts = countBy(byQuery.filter((s) => !agent || s.agent === agent), (s) => s.projectRoot);
  const agentCounts = countBy(byQuery.filter((s) => !project || s.projectRoot === project), (s) => s.agent);
  const agentsPresent = [...countBy(all, (s) => s.agent)].sort((a, b) => b[1] - a[1]).map(([id]) => id as AgentId);
  const multiAgent = agentsPresent.length > 1;

  const filtered = byQuery.filter((s) => (!project || s.projectRoot === project) && (!agent || s.agent === agent));
  const byCost = sort === "cost" && !!costMap;
  const ordered = byCost
    ? [...filtered].sort((a, b) => ((costOf(b) as number | null) ?? -1) - ((costOf(a) as number | null) ?? -1))
    : filtered;

  // A page of rows at a time: rendering thousands of sessions at once makes
  // every keystroke in the search box slow. A change of filter or sort goes
  // back to page 1; a shared link with ?s= opens on that session's page.
  const [initialPage] = useState(() => {
    const i = initial.s ? ordered.findIndex((s) => keyOf(s) === initial.s) : -1;
    return i > 0 ? Math.floor(i / PAGE_SIZE) : 0;
  });
  const pagination = usePagination(ordered.length, PAGE_SIZE, [query, project, agent, byCost].join("\u0000"), initialPage);
  const pageItems = pagination.slice(ordered);

  // Sections are drawn for the rows on this page; each heading still counts
  // every session in its section.
  const labelOf = (s: SessionSummary) => (byCost ? "Highest cost first" : recencyLabel(s.modifiedAt, now));
  const sectionTotals = countBy(ordered, labelOf);
  const sections: { label: string; items: SessionSummary[] }[] = [];
  for (const s of pageItems) {
    const label = labelOf(s);
    const last = sections[sections.length - 1];
    if (last?.label === label) last.items.push(s);
    else sections.push({ label, items: [s] });
  }

  // The details pane follows the selection, or the first row until there is one.
  const explicit = selected ? ordered.find((s) => keyOf(s) === selected) : undefined;
  const current = explicit ?? ordered[0];
  const totalCost = costMap ? filtered.reduce((n, s) => n + ((costOf(s) as number | null) ?? 0), 0) : null;
  const projectName = project ? labels.get(project) : null;
  const filtering = !!(query || project || agent);

  // Keep the URL in step so a view survives reloads and can be shared.
  useEffect(() => {
    const p = new URLSearchParams();
    if (project) p.set("project", project);
    if (agent) p.set("agent", agent);
    if (query) p.set("q", query);
    if (selected) p.set("s", selected);
    if (sort !== "recent") p.set("sort", sort);
    const qs = p.toString();
    if (window.location.search !== (qs ? `?${qs}` : "")) {
      window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
    }
  }, [project, agent, query, selected, sort]);

  // Leaving the narrow layout closes the sheet; the pane takes over.
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => mq.matches && setSheetOpen(false);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  function select(s: SessionSummary, open: boolean) {
    setSelected(keyOf(s));
    if (open && !window.matchMedia(WIDE).matches) setSheetOpen(true);
  }

  // Keyboard: / search, ↑↓ (or j k) move, Enter open, c copy the resume command.
  const keys = useRef({ ordered, current, pagination });
  useEffect(() => {
    keys.current = { ordered, current, pagination };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest("input, textarea, select, [contenteditable=true]");
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      if (typing) return;
      const { ordered, current, pagination } = keys.current;
      if (!ordered.length) return;
      const i = current ? ordered.indexOf(current) : -1;
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        const step = e.key === "ArrowDown" || e.key === "j" ? 1 : -1;
        const n = Math.min(Math.max(i + step, 0), ordered.length - 1);
        const next = ordered[n];
        setSelected(keyOf(next));
        // Moving past the first or last row of a page turns the page.
        const page = Math.floor(n / pagination.pageSize);
        if (page !== pagination.page) pagination.setPage(page);
        requestAnimationFrame(() => document.getElementById(rowId(keyOf(next)))?.scrollIntoView({ block: "nearest" }));
      } else if (e.key === "Enter" && current && !window.matchMedia(WIDE).matches) {
        e.preventDefault();
        setSheetOpen(true);
      } else if (e.key === "c" && current) {
        const cmd = resumeCommandFor(current);
        if (cmd) void copyText(cmd, "Resume command copied");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function clearFilters() {
    setQuery("");
    setProject(null);
    setAgent(null);
  }

  const detail = (onClose?: () => void) =>
    current ? (
      <SessionDetail
        key={keyOf(current)}
        session={current}
        models={models}
        prices={prices}
        cost={costOf(current)}
        now={now}
        onClose={onClose}
      />
    ) : (
      <EmptyState icon={<TerminalIcon size={18} />} title="No session selected" className="h-full" />
    );

  const welcome = <Welcome agents={agents} sessionCounts={Object.fromEntries(countBy(all, (s) => s.agent))} />;

  if (all.length === 0) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6">
        {welcome}
        <EmptyState icon={<TerminalIcon size={18} />} title="No sessions found on this machine">
          AgentSessions reads Claude Code, Codex, OpenCode and OpenClaw history from their default locations. Run a
          session in one of them and reload this page.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="mx-auto grid max-w-[1440px] lg:grid-cols-[244px_minmax(0,1fr)] xl:grid-cols-[244px_minmax(0,1fr)_440px]">
      {welcome}
      {/* filters */}
      <aside className="thin-scroll sticky top-14 hidden h-[calc(100dvh-3.5rem)] overflow-y-auto border-r border-hairline px-3 py-5 lg:block">
        <SideHeading>Projects</SideHeading>
        <ul className="space-y-px">
          <SideItem label="All projects" count={[...projectCounts.values()].reduce((a, b) => a + b, 0)} active={!project} onClick={() => setProject(null)} />
          {groups.map((g) => (
            <SideItem
              key={g.projectPath}
              label={labels.get(g.projectPath) ?? g.projectName}
              title={g.projectPath}
              count={projectCounts.get(g.projectPath) ?? 0}
              active={project === g.projectPath}
              onClick={() => setProject(project === g.projectPath ? null : g.projectPath)}
            />
          ))}
        </ul>
        {multiAgent && (
          <>
            <SideHeading className="mt-6">Agents</SideHeading>
            <ul className="space-y-px">
              <SideItem label="All agents" count={[...agentCounts.values()].reduce((a, b) => a + b, 0)} active={!agent} onClick={() => setAgent(null)} />
              {agentsPresent.map((id) => (
                <SideItem
                  key={id}
                  label={AGENTS[id].label}
                  swatch={agentColor(id)}
                  count={agentCounts.get(id) ?? 0}
                  active={agent === id}
                  onClick={() => setAgent(agent === id ? null : id)}
                />
              ))}
            </ul>
          </>
        )}
      </aside>

      {/* list */}
      <main className="min-w-0 px-4 pb-16 sm:px-6">
        <div className="sticky top-14 z-20 -mx-4 bg-canvas/90 px-4 pb-3 pt-5 backdrop-blur-md sm:-mx-6 sm:px-6">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <SearchIcon size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    if (query) setQuery("");
                    else e.currentTarget.blur();
                  }
                }}
                placeholder="Search sessions and messages…"
                title="Searches titles, prompts, projects, branches and agents, and from 3 characters every prompt and reply"
                aria-label="Search sessions"
                className="h-9 w-full rounded-lg border border-hairline bg-surface pl-9 pr-16 text-[13.5px] text-ink shadow-card placeholder:text-muted-soft focus:border-ink/30 focus:outline-none focus:ring-[3px] focus:ring-ink/[0.07]"
              />
              <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center">
                {query ? (
                  <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="rounded p-1 text-muted hover:text-ink">
                    <XIcon size={14} />
                  </button>
                ) : (
                  <span className="hidden sm:inline-flex">
                    <Kbd>/</Kbd>
                  </span>
                )}
              </span>
            </div>
            <Segmented
              label="Sort"
              value={byCost ? "cost" : "recent"}
              onChange={setSort}
              options={[
                { key: "recent", label: "Recent" },
                {
                  key: "cost",
                  label: "Cost",
                  disabled: !costMap,
                  title: costMap === null ? "Costs need ccusage" : costMap === undefined ? "Loading costs…" : undefined,
                },
              ]}
            />
          </div>

          {/* narrow screens: the filters as selects */}
          <div className="mt-2 grid grid-cols-2 gap-2 lg:hidden">
            <select
              aria-label="Project"
              value={project ?? ""}
              onChange={(e) => setProject(e.target.value || null)}
              className="h-9 min-w-0 rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-ink shadow-card"
            >
              <option value="">All projects</option>
              {groups.map((g) => (
                <option key={g.projectPath} value={g.projectPath}>
                  {labels.get(g.projectPath) ?? g.projectName} ({projectCounts.get(g.projectPath) ?? 0})
                </option>
              ))}
            </select>
            <select
              aria-label="Agent"
              value={agent ?? ""}
              onChange={(e) => setAgent((e.target.value || null) as AgentId | null)}
              disabled={!multiAgent}
              className="h-9 min-w-0 rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-ink shadow-card disabled:opacity-60"
            >
              <option value="">All agents</option>
              {agentsPresent.map((id) => (
                <option key={id} value={id}>
                  {AGENTS[id].label} ({agentCounts.get(id) ?? 0})
                </option>
              ))}
            </select>
          </div>

          <div className="mt-3 flex items-baseline justify-between gap-3 text-[12.5px] text-muted">
            <span className="min-w-0 truncate">
              <span className="font-semibold text-ink">{formatNumber(filtered.length)}</span>{" "}
              {filtered.length === 1 ? "session" : "sessions"}
              {projectName && <> in {projectName}</>}
              {agent && <> · {AGENTS[agent].label}</>}
              {messagesLoading && <span className="ml-2 text-muted-soft">· Searching messages…</span>}
              {messageResult?.ok && (
                <span className="ml-2 text-muted-soft" title="Sessions whose prompts or replies contain every word">
                  · {formatNumber(messageResult.count)}
                  {messageResult.truncated && "+"} matched in messages
                </span>
              )}
              {messageResult && !messageResult.ok && (
                <span className="ml-2 text-warning" title={messageResult.error}>
                  · Message search failed
                </span>
              )}
              {filtering && (
                <button type="button" onClick={clearFilters} className="ml-2 font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
                  Clear filters
                </button>
              )}
            </span>
            {totalCost !== null && (
              <span className="shrink-0" title="All-time cost of these sessions, from ccusage">
                <span className="font-semibold tabular-nums text-ink">{formatUSD(totalCost)}</span> total
              </span>
            )}
          </div>
        </div>

        {ordered.length === 0 && messagesLoading ? (
          <div className="rounded-xl border border-hairline bg-surface shadow-card">
            <EmptyState icon={<SearchIcon size={18} />} title="Searching messages…">
              The first search reads every transcript once, which can take a while with a large history. Later searches
              are instant.
            </EmptyState>
          </div>
        ) : ordered.length === 0 ? (
          <div className="rounded-xl border border-hairline bg-surface shadow-card">
            <EmptyState icon={<SearchIcon size={18} />} title={query ? `No sessions match “${query}”` : "No sessions match these filters"}>
              <button type="button" onClick={clearFilters} className={cx(buttonClass("secondary", "sm"), "mt-3")}>
                Clear filters
              </button>
            </EmptyState>
          </div>
        ) : (
          <div className="space-y-5">
            {sections.map((sec) => (
              <section key={sec.label}>
                <h2 className="mb-1.5 flex items-baseline gap-2 px-1 text-[12px] font-semibold text-muted">
                  {sec.label}
                  <span className="font-normal text-muted-soft">{sectionTotals.get(sec.label) ?? sec.items.length}</span>
                </h2>
                <ul className="divide-y divide-hairline-soft overflow-hidden rounded-xl border border-hairline bg-surface shadow-card">
                  {sec.items.map((s) => (
                    <SessionRow
                      key={keyOf(s)}
                      session={s}
                      active={!!explicit && keyOf(s) === selected}
                      implicit={!explicit && s === current}
                      showProject={!project}
                      projectLabel={labels.get(s.projectRoot) ?? s.projectName}
                      showAgent={multiAgent}
                      cost={costOf(s)}
                      now={now}
                      hit={hits?.get(keyOf(s))}
                      terms={highlightTerms}
                      onSelect={() => select(s, true)}
                    />
                  ))}
                </ul>
              </section>
            ))}
            <Pager
              pagination={pagination}
              noun="sessions"
              onPageChange={() => window.scrollTo({ top: 0 })}
              className="px-1"
            />
            <p className="hidden items-center justify-center gap-1.5 pt-2 text-[12px] text-muted-soft lg:flex">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> to move · <Kbd>/</Kbd> to search · <Kbd>C</Kbd> to copy the resume command
            </p>
          </div>
        )}
      </main>

      {/* details */}
      <aside
        aria-label="Session details"
        className="thin-scroll sticky top-14 hidden h-[calc(100dvh-3.5rem)] overflow-y-auto border-l border-hairline bg-surface xl:block"
      >
        {detail()}
      </aside>
      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} label="Session details">
        <div className="thin-scroll h-full overflow-y-auto">{detail(() => setSheetOpen(false))}</div>
      </Sheet>
    </div>
  );
}

function SideHeading({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <h2 className={cx("mb-1.5 px-2.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted-soft", className)}>{children}</h2>;
}

function SideItem({
  label,
  count,
  active,
  onClick,
  swatch,
  title,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  swatch?: string;
  title?: string;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-pressed={active}
        className={cx(
          "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors",
          active ? "bg-surface-strong font-medium text-ink" : "text-body hover:bg-surface-soft hover:text-ink",
          count === 0 && !active && "opacity-45",
        )}
      >
        {swatch && <Swatch color={swatch} />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-[12px] tabular-nums text-muted-soft">{count}</span>
      </button>
    </li>
  );
}

function SessionRow({
  session: s,
  active,
  implicit,
  showProject,
  projectLabel,
  showAgent,
  cost,
  now,
  hit,
  terms,
  onSelect,
}: {
  session: SessionSummary;
  active: boolean;
  implicit: boolean; // shown in the details pane before anything is picked
  showProject: boolean;
  projectLabel: string;
  showAgent: boolean;
  cost: CostState;
  now: number;
  hit?: MessageHit; // set when the search matched this session's messages
  terms: string[];
  onSelect: () => void;
}) {
  const resume = resumeCommandFor(s);
  const branch = branchSummary(s);
  const selectedCls = "bg-accent/[0.07] before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r-full before:bg-accent";
  return (
    <li id={rowId(keyOf(s))} className="group relative">
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className={cx(
          "relative flex w-full flex-col gap-1 px-4 py-3 text-left outline-offset-[-2px] transition-colors hover:bg-surface-soft",
          active && cx(selectedCls, "hover:bg-accent/[0.09]"),
          implicit && "xl:bg-accent/[0.07] xl:before:absolute xl:before:inset-y-2 xl:before:left-0 xl:before:w-[3px] xl:before:rounded-r-full xl:before:bg-accent",
        )}
      >
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">
            {s.title ?? s.firstPrompt ?? "Untitled session"}
          </span>
          <time className="shrink-0 text-[12px] tabular-nums text-muted-soft">{relativeTime(s.modifiedAt, now)}</time>
        </span>
        <span className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px] text-muted">
            {showAgent && (
              <>
                <Swatch color={agentColor(s.agent)} className="h-2 w-2" />
                <span className="shrink-0">{AGENTS[s.agent].label}</span>
              </>
            )}
            {showProject && (
              <>
                {showAgent && <Dot />}
                <span className="min-w-0 shrink truncate" title={s.projectPath}>
                  {projectLabel}
                </span>
              </>
            )}
            {branch.latest && (
              <>
                {(showAgent || showProject) && <Dot />}
                <span
                  className="flex min-w-0 shrink items-center gap-1"
                  title={[branch.latest, ...branch.others].join("\n")}
                >
                  <BranchIcon size={11} className="shrink-0 text-muted-soft" />
                  <span className="min-w-0 shrink truncate font-mono text-[11.5px]">{branch.latest}</span>
                  {branch.others.length > 0 && (
                    <span className="shrink-0 text-[11px] text-muted-soft">+{branch.others.length}</span>
                  )}
                </span>
              </>
            )}
            <Dot className="hidden sm:inline" />
            <span className="hidden shrink-0 sm:inline">{formatNumber(s.messageCount)} msgs</span>
          </span>
          <span
            className={cx(
              "shrink-0 text-[12px] font-medium tabular-nums",
              cost === "loading" ? "text-muted-soft" : "text-body-strong",
            )}
          >
            {cost === "unavailable" ? "" : costText(cost)}
          </span>
        </span>
        {hit && <HitSnippet hit={hit} terms={terms} />}
      </button>
      {resume && (
        <CopyButton
          text={resume}
          label="Copy resume"
          message="Resume command copied"
          className="absolute right-3 top-2 hidden items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] font-medium text-body-strong shadow-card hover:bg-surface-soft focus-visible:inline-flex group-hover:inline-flex"
        />
      )}
    </li>
  );
}

// The best-matching message under a row: who said it, an excerpt with the
// terms marked, and how many other messages matched.
function HitSnippet({ hit, terms }: { hit: MessageHit; terms: string[] }) {
  const s = hit.snippets[0];
  if (!s) return null;
  const more = hit.matches - 1;
  return (
    <span className="mt-0.5 flex items-baseline gap-2 text-[12px] leading-[1.5] text-muted">
      <span className="shrink-0 font-medium text-muted-soft">{s.role === "user" ? "You" : "Agent"}</span>
      <span className="line-clamp-2 min-w-0 flex-1 break-words">
        {s.before && "…"}
        {highlight(s.text, terms).map((r, i) =>
          r.match ? (
            <mark key={i} className="rounded-[3px] bg-accent/20 px-px text-ink">
              {r.text}
            </mark>
          ) : (
            <span key={i}>{r.text}</span>
          ),
        )}
        {s.after && "…"}
      </span>
      {more > 0 && (
        <span className="shrink-0 tabular-nums text-muted-soft">
          +{formatNumber(more)} more
        </span>
      )}
    </span>
  );
}

function Dot({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden className={cx("shrink-0 text-muted-soft", className)}>
      ·
    </span>
  );
}
