import { createClaudeAdapter } from "./claude";
import { createCodexAdapter } from "./codex";
import { createOpenclawAdapter } from "./openclaw";
import { createOpencodeAdapter } from "./opencode";
import { identifyProject } from "./projects";
import type { AgentAdapter, SessionSummary } from "./types";

export * from "./types";

// Every agent whose sessions the app can browse. Adding an agent means adding
// its adapter here; nothing outside lib/agents should need to change.
export function defaultAdapters(): AgentAdapter[] {
  return [
    createClaudeAdapter(),
    createCodexAdapter(),
    createOpencodeAdapter(),
    createOpenclawAdapter(),
  ];
}

// Adapters report the folder a session ran in. Group it under its project
// (the repo for worktrees and subfolders) and give that a readable name.
async function withProject(s: SessionSummary): Promise<SessionSummary> {
  const { root, name } = await identifyProject(s.projectPath);
  return root === s.projectRoot && name === s.projectName ? s : { ...s, projectRoot: root, projectName: name };
}

export async function listAllSessions(
  adapters: AgentAdapter[] = defaultAdapters(),
): Promise<SessionSummary[]> {
  // One broken agent shouldn't hide every other agent's sessions.
  const results = await Promise.all(
    adapters.map((a) => a.listSessions().catch(() => [] as SessionSummary[])),
  );
  // Newest first; ties (e.g. files checked out together) break by id so the
  // order never depends on filesystem timing.
  const sessions = await Promise.all(results.flat().map(withProject));
  return sessions.sort((a, b) => b.modifiedAt - a.modifiedAt || a.agent.localeCompare(b.agent) || a.id.localeCompare(b.id));
}
