// Session queries used by the pages. Parsing lives in lib/agents, accounting
// in lib/usage, aggregation in lib/query; this module wires them together.
import { listAllSessions, type AgentAdapter, type SessionSummary } from "./agents";
import { processSingleton } from "./process-cache";
import { buildAnalytics, type AnalyticsView } from "./query/analytics";
import { defaultCcusageClient, type CcusageClient } from "./usage/ccusage";
import { getUsageReport, sinceDate } from "./usage/report";
import { sessionCostKey, type UsageReport } from "./usage/types";

export type { ModelStats, SessionSummary, TokenStats } from "./agents";

export type ProjectGroup = {
  projectPath: string; // the project's root folder (sessions' projectRoot)
  projectName: string;
  projectDirKey: string;
  sessions: SessionSummary[];
  lastActivity: number; // max modifiedAt across its sessions
};

// `adapters` and `client` are overridable so tests can point the parsers and
// ccusage at fixtures.
export type SourceOptions = { adapters?: AgentAdapter[]; client?: CcusageClient };

// Requests that arrive while the default scan runs (a page and the API
// routes it calls, or two tabs) wait for that scan instead of starting their
// own. Shared across routes; see processSingleton.
const inflight = processSingleton("sessions.inflight", () => ({ scan: null as Promise<SessionSummary[]> | null }));

export async function listSessions(adapters?: AgentAdapter[]): Promise<SessionSummary[]> {
  if (adapters) return listAllSessions(adapters);
  if (!inflight.scan) {
    inflight.scan = listAllSessions().finally(() => {
      inflight.scan = null;
    });
  }
  return inflight.scan;
}

// Sessions grouped by project root, so worktrees and subfolders of a repo
// land in the repo's group. Projects worked on with several agents get one
// group holding all of their sessions.
export function groupByProject(sessions: SessionSummary[]): ProjectGroup[] {
  const byProject = new Map<string, ProjectGroup>();

  for (const s of sessions) {
    let group = byProject.get(s.projectRoot);
    if (!group) {
      group = {
        projectPath: s.projectRoot,
        projectName: s.projectName,
        projectDirKey: s.projectDirKey,
        sessions: [],
        lastActivity: 0,
      };
      byProject.set(s.projectRoot, group);
    }
    group.sessions.push(s);
    group.lastActivity = Math.max(group.lastActivity, s.modifiedAt);
  }

  const groups = [...byProject.values()];
  groups.sort((a, b) => b.lastActivity - a.lastActivity || a.projectPath.localeCompare(b.projectPath));
  return groups;
}

export async function listProjectGroups(adapters?: AgentAdapter[]): Promise<ProjectGroup[]> {
  return groupByProject(await listSessions(adapters));
}

// Each session's all-time cost from ccusage, keyed by `sessionCostKey`.
// null when ccusage can't run; a session's own entry is null when none of
// its models has a price.
export type SessionCosts = Record<string, number | null>;

export async function getSessionCosts(opts: SourceOptions = {}): Promise<SessionCosts | null> {
  const report = await (opts.client ?? defaultCcusageClient()).sessions();
  if (!report.ok) return null;
  return Object.fromEntries(report.data.sessions.map((u) => [sessionCostKey(u), u.cost]));
}

export async function getUsage(
  days: number,
  opts: SourceOptions & { now?: Date } = {},
): Promise<{ sessions: SessionSummary[]; usage: UsageReport }> {
  const sessions = await listSessions(opts.adapters);
  const usage = await getUsageReport(sessions, { days, now: opts.now, client: opts.client });
  return { sessions, usage };
}

// The Analytics page's period: the last N days, or all time.
export type Period = 7 | 30 | 90 | 365 | "all";

export async function getAnalytics(
  period: Period = 30,
  opts: SourceOptions & { now?: Date } = {},
): Promise<AnalyticsView> {
  const sessions = await listSessions(opts.adapters);
  const days = period === "all" ? null : period;
  const usage = await getUsageReport(sessions, {
    // Twice the window, for the comparison with the period before it.
    days: days === null ? null : days * 2,
    since: days === null ? undefined : sinceDate(days, opts.now),
    now: opts.now,
    client: opts.client,
  });
  return buildAnalytics(sessions, usage, { days, now: opts.now });
}
