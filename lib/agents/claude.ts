import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFileCache } from "./file-cache";
import { claudeWorktreeName } from "./projects";
import { forEachLine, mapLimit } from "./lines";
import { trackScan } from "./progress";
import {
  cleanPromptText,
  extractText,
  num,
  obj,
  parseLine,
  projectName,
  searchText,
  str,
  topModel,
  UsageTally,
  type Json,
} from "./parse-utils";
import type { AgentAdapter, SessionMessage, SessionMessages, SessionSummary, TokenStats } from "./types";

// Claude Code stores every session as a JSONL file at:
//   <root>/<encoded-project-path>/<session-uuid>.jsonl
// with subagent transcripts beside it at:
//   <root>/<encoded-project-path>/<session-uuid>/subagents/*.jsonl
// The directory name is the absolute project path with "/" -> "-".

// Where Claude Code keeps projects. CLAUDE_CONFIG_DIR (comma-separated) wins
// outright when set; otherwise both default locations are checked, the XDG
// one first. Same lookup as ccusage, so both tools see the same sessions.
export function claudeRoots(
  env: Record<string, string | undefined> = process.env,
  home = os.homedir(),
): string[] {
  const configured = (env.CLAUDE_CONFIG_DIR ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.startsWith("~/") ? path.join(home, p.slice(2)) : p));
  const bases = configured.length
    ? configured
    : [path.join(home, ".config", "claude"), path.join(home, ".claude")];
  return bases.map((b) => path.join(b, "projects"));
}

function decodeDirKey(dirKey: string): string {
  // Best-effort fallback when no cwd is recorded: "-Users-foo-bar" -> "/Users/foo/bar".
  // Lossy (real "-" in names can't be recovered) so we prefer the cwd field.
  return dirKey.replace(/-/g, "/");
}

// One API response. Claude Code writes a line per content block and repeats
// `usage` on each, so responses are keyed and the last line wins: early lines
// can carry a partial streaming snapshot (e.g. output_tokens: 0).
type Response = {
  model: string | null;
  usage: TokenStats | null;
  sidechain: boolean;
  timestamp: string | null;
};

// Everything derived from one file. Cached per file, merged per session.
type FileParse = {
  title: string | null;
  lastPromptField: string | null;
  firstPrompt: string | null;
  lastPrompt: string | null;
  cwd: string | null;
  gitBranch: string | null;
  branches: string[]; // named branches, least recently used first
  worktrees: string[]; // worktree names, least recently used first
  version: string | null;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  userTurns: number; // main-thread user lines
  responses: Map<string, Response>; // insertion order = first appearance
  tools: Map<string, string>; // tool_use id -> tool name
};

// Same keys as ccusage. With a requestId: message.id + requestId. Without one
// (e.g. Ollama/LiteLLM backends), a line continues its parent's response when
// parentUuid points at a line with the same message.id; otherwise it is keyed
// by session + timestamp.
function responseKey(
  o: Json,
  msg: Json,
  line: number,
  byUuid: Map<string, { key: string; messageId: string | null }>,
): string {
  const id = str(msg.id);
  const req = str(o.requestId);
  if (id && req) return `${id}:${req}`;
  const parent = byUuid.get(str(o.parentUuid) ?? "");
  if (id && parent?.messageId === id) return parent.key;
  const ts = str(o.timestamp);
  if (ts) return `${str(o.sessionId) ?? ""}@${ts}`;
  return `line:${line}`;
}

function readUsage(u: Json): TokenStats {
  return {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
  };
}

async function parseFile(filePath: string): Promise<FileParse> {
  const raw = await fs.readFile(filePath, "utf8");
  const p: FileParse = {
    title: null,
    lastPromptField: null,
    firstPrompt: null,
    lastPrompt: null,
    cwd: null,
    gitBranch: null,
    branches: [],
    worktrees: [],
    version: null,
    firstTimestamp: null,
    lastTimestamp: null,
    userTurns: 0,
    responses: new Map(),
    tools: new Map(),
  };

  const byUuid = new Map<string, { key: string; messageId: string | null }>();
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const o = parseLine(lines[i]);
    if (!o) continue;

    const type = o.type;

    if (type === "ai-title" && typeof o.aiTitle === "string") {
      p.title = o.aiTitle;
      continue;
    }
    if (type === "last-prompt" && typeof o.lastPrompt === "string") {
      p.lastPromptField = cleanPromptText(o.lastPrompt) || null;
      continue;
    }
    if (type !== "user" && type !== "assistant") continue;

    // Sidechain lines are subagent traffic: they count toward usage and tool
    // calls, but not toward the main thread's prompts, turns or context.
    const sidechain = o.isSidechain === true;
    const msg = obj(o.message);

    if (!sidechain) {
      if (typeof o.cwd === "string") {
        if (!p.cwd) p.cwd = o.cwd;
        touch(p.worktrees, claudeWorktreeName(o.cwd));
      }
      // "HEAD" is what Claude Code records on a detached checkout, which is
      // how its worktrees usually start: not a branch anyone would recognise.
      if (typeof o.gitBranch === "string" && o.gitBranch && o.gitBranch !== "HEAD") {
        p.gitBranch = o.gitBranch;
        touch(p.branches, o.gitBranch);
      }
      if (typeof o.version === "string") p.version = o.version;
      if (typeof o.timestamp === "string") {
        if (!p.firstTimestamp) p.firstTimestamp = o.timestamp;
        p.lastTimestamp = o.timestamp;
      }
    }

    if (type === "user") {
      if (sidechain) continue;
      p.userTurns++;
      const text = extractText(msg?.content);
      const cleaned = text ? cleanPromptText(text) : "";
      if (cleaned) {
        if (!p.firstPrompt) p.firstPrompt = cleaned;
        p.lastPrompt = cleaned;
      }
      continue;
    }

    if (!msg) continue;
    const key = responseKey(o, msg, i, byUuid);
    const uuid = str(o.uuid);
    if (uuid) byUuid.set(uuid, { key, messageId: str(msg.id) });
    const u = obj(msg.usage);
    const prev = p.responses.get(key);
    p.responses.set(key, {
      model: str(msg.model) ?? prev?.model ?? null,
      usage: u ? readUsage(u) : (prev?.usage ?? null),
      sidechain,
      timestamp: str(o.timestamp) ?? prev?.timestamp ?? null,
    });

    if (Array.isArray(msg.content)) {
      msg.content.forEach((b, j) => {
        const block = obj(b);
        if (block?.type !== "tool_use") return;
        const toolId = str(block.id) ?? `${key}#${j}`;
        p.tools.set(toolId, str(block.name) ?? "unknown");
      });
    }
  }

  return p;
}

// Moves a name to the end of a least-recently-used list. Sessions that hop
// between many worktrees keep only the latest few.
const MAX_NAMES = 20;

function touch(list: string[], name: string | null) {
  if (!name || list.at(-1) === name) return;
  const i = list.indexOf(name);
  if (i >= 0) list.splice(i, 1);
  list.push(name);
  if (list.length > MAX_NAMES) list.shift();
}

const fileCache = createFileCache(parseFile, "claude.sessions");

// Main-thread prompts and replies, for message search. A reply is written
// one content block per line, and a block can repeat across streaming
// snapshots, so text blocks are de-duplicated per response.
async function parseMessages(filePath: string): Promise<SessionMessage[]> {
  const out: SessionMessage[] = [];
  const seen = new Set<string>();
  await forEachLine(filePath, (line) => {
    const o = parseLine(line);
    if (!o || o.isSidechain === true || (o.type !== "user" && o.type !== "assistant")) return;
    const msg = obj(o.message);
    const at = str(o.timestamp);
    if (o.type === "user") {
      const text = searchText(cleanPromptText(extractText(msg?.content) ?? ""));
      if (text) out.push({ role: "user", text, at });
      return;
    }
    if (!Array.isArray(msg?.content)) return;
    for (const b of msg.content) {
      const block = obj(b);
      if (block?.type !== "text" || typeof block.text !== "string") continue;
      const text = searchText(block.text);
      const key = `${str(msg.id) ?? at}\u0000${text}`;
      if (!text || seen.has(key)) continue;
      seen.add(key);
      out.push({ role: "assistant", text, at });
    }
  });
  return out;
}

const messageCache = createFileCache(parseMessages, "claude.messages");

// A session is its main transcript plus any subagent transcripts.
type SessionFiles = {
  id: string;
  dirKey: string;
  main: string;
  subagents: string[];
};

async function listJsonl(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
}

async function discover(roots: string[]): Promise<SessionFiles[]> {
  // The same directory can be reachable twice (symlinks, or CLAUDE_CONFIG_DIR
  // listing a default location); scan each real directory once.
  const real = new Set<string>();
  for (const root of roots) {
    try {
      real.add(await fs.realpath(root));
    } catch {
      // root doesn't exist on this machine
    }
  }

  const found: SessionFiles[] = [];
  for (const root of real) {
    let dirs: string[];
    try {
      dirs = await fs.readdir(root);
    } catch {
      continue;
    }
    await Promise.all(
      dirs.map(async (dirKey) => {
        const dirPath = path.join(root, dirKey);
        const mains = await listJsonl(dirPath);
        await Promise.all(
          mains.map(async (file) => {
            const id = path.basename(file, ".jsonl");
            const subDir = path.join(dirPath, id, "subagents");
            const subagents = (await listJsonl(subDir)).map((f) => path.join(subDir, f));
            found.push({ id, dirKey, main: path.join(dirPath, file), subagents });
          }),
        );
      }),
    );
  }
  return found;
}

async function buildSession(files: SessionFiles): Promise<SessionSummary | null> {
  const main = await fileCache.get(files.main);
  if (!main) return null;
  const subs = (await Promise.all(files.subagents.map((f) => fileCache.get(f)))).filter(
    (s) => s !== null,
  );
  const m = main.value;

  // Merge responses and tool calls across files; a key seen twice (e.g. a
  // subagent turn also written inline as a sidechain) counts once.
  const responses = new Map<string, Response>(m.responses);
  const toolIds = new Map<string, string>(m.tools);
  for (const s of subs) {
    for (const [k, r] of s.value.responses) responses.set(k, { ...r, sidechain: true });
    for (const [k, t] of s.value.tools) toolIds.set(k, t);
  }

  const tally = new UsageTally();
  const mainTurnsByModel = new Map<string, number>();
  let mainResponses = 0;
  let contextTokens = 0;

  for (const r of responses.values()) {
    if (!r.sidechain) mainResponses++;
    if (!r.usage) continue;
    tally.add(r.model, r.usage, r.timestamp);
    // The most recent main-thread prompt size (input + cache read) is the best
    // estimate of how large the conversation context currently is.
    const prompt = r.usage.input + r.usage.cacheRead;
    if (!r.sidechain && prompt > 0) contextTokens = prompt;
    // Subagents often run on a cheaper model and shouldn't decide the
    // session's primary model.
    if (!r.sidechain && r.model && r.model !== "<synthetic>") {
      mainTurnsByModel.set(r.model, (mainTurnsByModel.get(r.model) ?? 0) + 1);
    }
  }

  const messageCount = m.userTurns + mainResponses;
  // A file with zero real turns is an empty/aborted session — skip it.
  if (messageCount === 0 && !m.firstPrompt && !m.title) return null;

  const tools: Record<string, number> = {};
  for (const name of toolIds.values()) tools[name] = (tools[name] ?? 0) + 1;

  const projectPath = m.cwd ?? decodeDirKey(files.dirKey);
  const all = [main, ...subs];

  return {
    agent: "claude",
    id: files.id,
    usageKey: files.id,
    projectPath,
    projectRoot: projectPath,
    projectDirKey: files.dirKey,
    projectName: projectName(projectPath),
    title: m.title,
    firstPrompt: m.firstPrompt,
    lastPrompt: m.lastPromptField ?? m.lastPrompt,
    messageCount,
    gitBranch: m.gitBranch,
    branches: m.branches,
    worktrees: m.worktrees,
    version: m.version,
    firstTimestamp: m.firstTimestamp,
    lastTimestamp: m.lastTimestamp,
    modifiedAt: Math.max(...all.map((f) => f.mtimeMs)),
    sizeBytes: all.reduce((n, f) => n + f.size, 0),
    tokens: tally.tokens,
    models: tally.models,
    daily: tally.daily(),
    tools,
    toolCalls: toolIds.size,
    contextTokens,
    primaryModel: topModel(mainTurnsByModel),
    subagentCount: subs.length,
  };
}

export function createClaudeAdapter(roots: string[] = claudeRoots()): AgentAdapter {
  return {
    id: "claude",

    async listSessions() {
      const files = await discover(roots);
      const scan = trackScan("claude", files.length);
      const built = await Promise.all(
        files.map((f) =>
          buildSession(f)
            .catch(() => null)
            .finally(scan.tick),
        ),
      ).finally(scan.end);

      // A session id found under two roots keeps its most recently touched copy.
      const byId = new Map<string, SessionSummary>();
      for (const s of built) {
        if (!s) continue;
        const prev = byId.get(s.id);
        if (!prev || s.modifiedAt > prev.modifiedAt) byId.set(s.id, s);
      }
      return [...byId.values()];
    },

    async listMessages() {
      const files = await discover(roots);
      // Same rule as listSessions: a session id under two roots keeps its
      // most recently touched copy.
      const byId = new Map<string, { mtimeMs: number; value: SessionMessages }>();
      await mapLimit(files, 8, async (f) => {
        const cached = await messageCache.get(f.main).catch(() => null);
        if (!cached?.value.length) return;
        const prev = byId.get(f.id);
        if (prev && prev.mtimeMs >= cached.mtimeMs) return;
        byId.set(f.id, { mtimeMs: cached.mtimeMs, value: { agent: "claude", id: f.id, messages: cached.value } });
      });
      return [...byId.values()].map((e) => e.value);
    },
  };
}
