// Shared contract between agent adapters and the rest of the app.
// Client-safe: no node imports, so components can import these types and the
// capability table directly.

// Ids match ccusage's `agent` field, so usage rows join to sessions directly.
export type AgentId = "claude" | "codex" | "opencode" | "openclaw";

// What the UI may offer for an agent's sessions. Components read these flags
// instead of branching on the agent id.
export type AgentCapabilities = {
  resume: boolean; // can reopen the session in its own CLI
  fork: boolean; // can branch it into a new session id
  crossModel: boolean; // can resume it on a different model/backend
  messageSearch: boolean; // its transcripts' message text can be searched
};

export type AgentInfo = { label: string; capabilities: AgentCapabilities };

export const AGENTS: Record<AgentId, AgentInfo> = {
  claude: {
    label: "Claude Code",
    capabilities: { resume: true, fork: true, crossModel: true, messageSearch: true },
  },
  codex: {
    label: "Codex",
    capabilities: { resume: true, fork: false, crossModel: false, messageSearch: true },
  },
  opencode: {
    label: "OpenCode",
    capabilities: { resume: true, fork: true, crossModel: false, messageSearch: true },
  },
  openclaw: {
    label: "OpenClaw",
    capabilities: { resume: false, fork: false, crossModel: false, messageSearch: true },
  },
};

export function isAgentId(v: string): v is AgentId {
  return Object.hasOwn(AGENTS, v);
}

// Display name for any agent id ccusage reports, including ones we have no
// adapter for yet (those are cost-only).
export function agentLabel(id: string): string {
  return isAgentId(id) ? AGENTS[id].label : id.charAt(0).toUpperCase() + id.slice(1);
}

// Token counts as recorded in each assistant message's `usage` block.
export type TokenStats = {
  input: number;
  output: number;
  cacheRead: number; // tokens read from prompt cache (cheap)
  cacheWrite: number; // tokens written to prompt cache
};

// Per-model rollup within a session.
export type ModelStats = TokenStats & { messages: number };

// Tokens one model used on one local calendar day. Lets usage be split by day
// (Analytics fallback timeline, team export) without re-reading the logs.
export type DailyModelUsage = {
  date: string; // YYYY-MM-DD, local time
  model: string;
  tokens: TokenStats;
};

export type SessionSummary = {
  agent: AgentId;
  id: string; // the agent's own session id (what resume takes)
  usageKey: string; // the id ccusage reports this session under
  projectPath: string; // real cwd of the session (what resume cds into)
  projectRoot: string; // the project it belongs to: the repo for worktrees and subfolders
  projectDirKey: string; // agent-specific grouping key on disk
  projectName: string; // readable project name, for display
  title: string | null; // AI-generated session title, if any
  firstPrompt: string | null; // the opening user prompt
  lastPrompt: string | null; // the most recent user prompt
  messageCount: number; // main-thread user turns + assistant responses
  gitBranch: string | null; // latest named branch (detached HEAD is skipped)
  branches: string[]; // named branches the session ran on, least recently used first
  worktrees: string[]; // worktree names it ran in, least recently used first
  version: string | null;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  modifiedAt: number; // newest mtime (ms) across the session's files
  sizeBytes: number; // total size across the session's files
  tokens: TokenStats; // every API response, subagents included
  models: Record<string, ModelStats>; // per-model breakdown, subagents included
  daily: DailyModelUsage[]; // the same usage split by day and model
  tools: Record<string, number>; // tool name -> call count, subagents included
  toolCalls: number; // total tool_use blocks
  contextTokens: number; // last main-thread turn's input+cacheRead ≈ live thread size
  primaryModel: string | null; // model with the most main-thread responses
  subagentCount: number; // subagent transcripts attached to this session
};

// One user prompt or assistant reply, as plain text. Tool calls, tool
// output and injected context are left out: search covers what was said.
export type SessionMessage = {
  role: "user" | "assistant";
  text: string;
  at: string | null; // ISO timestamp, when the log records one
};

// A session's main-thread conversation, for message search.
export type SessionMessages = {
  agent: AgentId;
  id: string; // same id as the session's SessionSummary
  messages: SessionMessage[];
};

// Each agent's reader. Resume commands live in ./commands (client-safe), so
// adapters only find and parse sessions.
export interface AgentAdapter {
  id: AgentId;
  listSessions(): Promise<SessionSummary[]>;
  // Message text for search. Read lazily, on the first search, and cached
  // per file like listSessions, so browsing never pays for it.
  listMessages?(): Promise<SessionMessages[]>;
}
