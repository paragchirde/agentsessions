import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createFileCache } from "./file-cache";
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

// Codex CLI / Codex Desktop write one "rollout" JSONL per session:
//   $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl
//   $CODEX_HOME/archived_sessions/rollout-<timestamp>-<uuid>.jsonl
// optionally zstd-compressed (.jsonl.zst). Each line is
// {timestamp, type, payload}; the types we read are session_meta,
// turn_context (current model), event_msg (user_message, token_count) and
// response_item (assistant messages and tool calls).

export function codexHome(
  env: Record<string, string | undefined> = process.env,
  home = os.homedir(),
): string {
  return env.CODEX_HOME?.trim() || path.join(home, ".codex");
}

// zstd landed in node:zlib in Node 22.15 / 23.8. Older runtimes skip .zst files.
const zstdDecompress = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer })
  .zstdDecompressSync;

export const codexSupportsZstd = typeof zstdDecompress === "function";

type CodexParse = {
  id: string | null;
  cwd: string | null;
  gitBranch: string | null;
  version: string | null;
  firstPrompt: string | null;
  lastPrompt: string | null;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  userTurns: number;
  assistantMessages: number;
  tally: UsageTally;
  responsesByModel: Map<string, number>;
  tools: Record<string, number>;
  toolCalls: number;
  contextTokens: number;
};

async function readRollout(filePath: string): Promise<string> {
  if (!filePath.endsWith(".zst")) return fs.readFile(filePath, "utf8");
  if (!zstdDecompress) throw new Error("zstd unavailable in this Node version");
  return zstdDecompress(await fs.readFile(filePath)).toString("utf8");
}

// Codex reports input including cached tokens; split them the way ccusage
// does so totals line up: input = uncached input, cacheRead = cached input.
function codexTokens(u: Json | null): TokenStats {
  const input = num(u?.input_tokens);
  const cached = num(u?.cached_input_tokens);
  return {
    input: Math.max(0, input - cached),
    output: num(u?.output_tokens),
    cacheRead: cached,
    cacheWrite: 0,
  };
}

function diffTokens(now: TokenStats, prev: TokenStats): TokenStats | null {
  const d = {
    input: now.input - prev.input,
    output: now.output - prev.output,
    cacheRead: now.cacheRead - prev.cacheRead,
    cacheWrite: 0,
  };
  // Counters went backwards (a reset); the caller falls back to last usage.
  if (d.input < 0 || d.output < 0 || d.cacheRead < 0) return null;
  return d;
}

const TOOL_ITEMS: Record<string, (p: Json) => string> = {
  function_call: (p) => str(p.name) ?? "function",
  custom_tool_call: (p) => str(p.name) ?? "custom_tool",
  local_shell_call: () => "shell",
  web_search_call: () => "web_search",
};

async function parseRollout(filePath: string): Promise<CodexParse> {
  const raw = await readRollout(filePath);
  const p: CodexParse = {
    id: null,
    cwd: null,
    gitBranch: null,
    version: null,
    firstPrompt: null,
    lastPrompt: null,
    firstTimestamp: null,
    lastTimestamp: null,
    userTurns: 0,
    assistantMessages: 0,
    tally: new UsageTally(),
    responsesByModel: new Map(),
    tools: {},
    toolCalls: 0,
    contextTokens: 0,
  };

  let model: string | null = null;
  let prevTotal: TokenStats | null = null;
  // Older rollouts have no user_message events; their prompts live in
  // response_item messages instead, interleaved with injected context.
  const fallbackPrompts: string[] = [];
  let sawUserEvent = false;

  for (const line of raw.split("\n")) {
    const o = parseLine(line);
    if (!o) continue;
    const ts = str(o.timestamp);
    if (ts) {
      if (!p.firstTimestamp) p.firstTimestamp = ts;
      p.lastTimestamp = ts;
    }
    const payload = obj(o.payload) ?? {};
    const ptype = str(payload.type);

    switch (o.type) {
      case "session_meta": {
        p.id ??= str(payload.id);
        p.cwd ??= str(payload.cwd);
        p.version ??= str(payload.cli_version);
        p.gitBranch ??= str(obj(payload.git)?.branch);
        break;
      }
      case "turn_context": {
        model = str(payload.model) ?? model;
        p.cwd ??= str(payload.cwd);
        break;
      }
      case "event_msg": {
        if (ptype === "user_message") {
          sawUserEvent = true;
          p.userTurns++;
          const text = cleanPromptText(str(payload.message) ?? "");
          if (text) {
            p.firstPrompt ??= text;
            p.lastPrompt = text;
          }
        } else if (ptype === "token_count") {
          const info = obj(payload.info);
          if (!info) break;
          const total = obj(info.total_token_usage) ? codexTokens(obj(info.total_token_usage)) : null;
          const last = codexTokens(obj(info.last_token_usage));
          // Cumulative totals are authoritative: repeated token_count events
          // with an unchanged total add nothing.
          const delta = total ? (prevTotal ? diffTokens(total, prevTotal) : total) : last;
          if (total) prevTotal = total;
          const usage = delta ?? last;
          if (usage.input + usage.output + usage.cacheRead > 0) {
            p.tally.add(model, usage, ts);
            if (model) p.responsesByModel.set(model, (p.responsesByModel.get(model) ?? 0) + 1);
          }
          const prompt = num(obj(info.last_token_usage)?.input_tokens);
          if (prompt > 0) p.contextTokens = prompt;
        }
        break;
      }
      case "response_item": {
        if (ptype === "message") {
          const role = str(payload.role);
          if (role === "assistant") p.assistantMessages++;
          if (role === "user") {
            const text = cleanPromptText(extractText(payload.content) ?? "");
            if (text && !text.startsWith("# AGENTS.md")) fallbackPrompts.push(text);
          }
        } else if (ptype && TOOL_ITEMS[ptype]) {
          const name = TOOL_ITEMS[ptype](payload);
          p.tools[name] = (p.tools[name] ?? 0) + 1;
          p.toolCalls++;
        }
        break;
      }
    }
  }

  if (!sawUserEvent && fallbackPrompts.length) {
    p.userTurns = fallbackPrompts.length;
    p.firstPrompt = fallbackPrompts[0];
    p.lastPrompt = fallbackPrompts[fallbackPrompts.length - 1];
  }
  return p;
}

const fileCache = createFileCache(parseRollout, "codex.sessions");

// Prompts and replies, for message search. Prompts come from user_message
// events; older rollouts without them fall back to response_item messages,
// the same way parseRollout finds prompts. Replies are assistant
// response_item messages (output_text blocks).
// Only lines whose opening bytes name a session header, a user_message event
// or a message item are parsed; the rest (tool output, reasoning, token
// counts) is most of a rollout's size and is skipped unparsed.
const MESSAGE_LINE = /"session_meta"|"user_message"|"type":\s*"message"/;

async function parseRolloutMessages(filePath: string): Promise<{ id: string | null; messages: SessionMessage[] }> {
  let id: string | null = null;
  const events: SessionMessage[] = [];
  const fallback: SessionMessage[] = [];
  let sawUserEvent = false;

  await forEachLine(filePath, (line) => {
    if (!MESSAGE_LINE.test(line.slice(0, 300))) return;
    const o = parseLine(line);
    if (!o) return;
    const at = str(o.timestamp);
    const payload = obj(o.payload) ?? {};
    const ptype = str(payload.type);
    if (o.type === "session_meta") {
      id ??= str(payload.id);
    } else if (o.type === "event_msg" && ptype === "user_message") {
      sawUserEvent = true;
      const text = searchText(cleanPromptText(str(payload.message) ?? ""));
      if (text) events.push({ role: "user", text, at });
    } else if (o.type === "response_item" && ptype === "message") {
      const role = str(payload.role);
      if (role === "assistant") {
        const parts = Array.isArray(payload.content) ? payload.content.map(obj) : [];
        const text = searchText(
          parts
            .filter((b) => b?.type === "output_text" || b?.type === "text")
            .map((b) => str(b?.text) ?? "")
            .join("\n"),
        );
        if (text) {
          events.push({ role: "assistant", text, at });
          fallback.push({ role: "assistant", text, at });
        }
      } else if (role === "user") {
        const text = searchText(cleanPromptText(extractText(payload.content) ?? ""));
        if (text && !text.startsWith("# AGENTS.md")) fallback.push({ role: "user", text, at });
      }
    }
  });
  return { id, messages: sawUserEvent ? events : fallback };
}

const messageCache = createFileCache(parseRolloutMessages, "codex.messages");

const ROLLOUT = /\.jsonl(\.zst)?$/;

async function walk(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map(async (e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return walk(full);
      return ROLLOUT.test(e.name) ? [full] : [];
    }),
  );
  return nested.flat();
}

// ccusage keys Codex sessions by the rollout path relative to sessions/ (or
// archived_sessions/) without its extension, e.g. "2026/12/04/rollout-…".
export function codexUsageKey(baseDir: string, filePath: string): string {
  return path.relative(baseDir, filePath).split(path.sep).join("/").replace(ROLLOUT, "");
}

// Codex keeps user-visible thread names in session_index.jsonl; the newest
// entry per id wins.
async function readThreadNames(home: string): Promise<Map<string, string>> {
  const names = new Map<string, { name: string; at: string }>();
  let raw = "";
  try {
    raw = await fs.readFile(path.join(home, "session_index.jsonl"), "utf8");
  } catch {
    return new Map();
  }
  for (const line of raw.split("\n")) {
    const o = parseLine(line);
    const id = str(o?.id);
    const name = str(o?.thread_name);
    if (!id || !name) continue;
    const at = str(o?.updated_at) ?? "";
    const prev = names.get(id);
    if (!prev || at >= prev.at) names.set(id, { name, at });
  }
  return new Map([...names].map(([id, v]) => [id, v.name]));
}

function idFromFilename(filePath: string): string {
  // rollout-2026-12-04T08-00-00-<uuid>.jsonl -> <uuid>
  const m = path.basename(filePath).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1] : path.basename(filePath).replace(ROLLOUT, "");
}

export function createCodexAdapter(home: string = codexHome()): AgentAdapter {
  return {
    id: "codex",

    async listSessions() {
      const bases = [path.join(home, "sessions"), path.join(home, "archived_sessions")];
      const [titles, ...fileLists] = await Promise.all([
        readThreadNames(home),
        ...bases.map((b) => walk(b)),
      ]);

      const scan = trackScan("codex", fileLists.reduce((n, l) => n + l.length, 0));
      const built = await Promise.all(
        bases.flatMap((base, i) =>
          fileLists[i].map(async (file): Promise<SessionSummary | null> => {
            if (file.endsWith(".zst") && !codexSupportsZstd) return null;
            const cached = await fileCache.get(file).catch(() => null);
            if (!cached) return null;
            const p = cached.value;
            const messageCount = p.userTurns + p.assistantMessages;
            if (messageCount === 0 && !p.firstPrompt) return null;

            const id = p.id ?? idFromFilename(file);
            const projectPath = p.cwd ?? home;
            return {
              agent: "codex",
              id,
              usageKey: codexUsageKey(base, file),
              projectPath,
              projectRoot: projectPath,
              projectDirKey: projectPath,
              projectName: projectName(projectPath),
              title: titles.get(id) ?? null,
              firstPrompt: p.firstPrompt,
              lastPrompt: p.lastPrompt,
              messageCount,
              gitBranch: p.gitBranch,
              branches: p.gitBranch ? [p.gitBranch] : [],
              worktrees: [],
              version: p.version,
              firstTimestamp: p.firstTimestamp,
              lastTimestamp: p.lastTimestamp,
              modifiedAt: cached.mtimeMs,
              sizeBytes: cached.size,
              tokens: p.tally.tokens,
              models: p.tally.models,
              daily: p.tally.daily(),
              tools: p.tools,
              toolCalls: p.toolCalls,
              contextTokens: p.contextTokens,
              primaryModel: topModel(p.responsesByModel),
              subagentCount: 0,
            };
          }),
        ).map((pending) => pending.finally(scan.tick)),
      ).finally(scan.end);

      // A rollout can exist both live and archived; keep the newest copy.
      const byId = new Map<string, SessionSummary>();
      for (const s of built) {
        if (!s) continue;
        const prev = byId.get(s.id);
        if (!prev || s.modifiedAt > prev.modifiedAt) byId.set(s.id, s);
      }
      return [...byId.values()];
    },

    async listMessages() {
      const files = (
        await Promise.all([walk(path.join(home, "sessions")), walk(path.join(home, "archived_sessions"))])
      ).flat();
      const byId = new Map<string, { mtimeMs: number; value: SessionMessages }>();
      await mapLimit(files, 4, async (file) => {
        if (file.endsWith(".zst") && !codexSupportsZstd) return;
        const cached = await messageCache.get(file).catch(() => null);
        if (!cached?.value.messages.length) return;
        const id = cached.value.id ?? idFromFilename(file);
        const prev = byId.get(id);
        if (prev && prev.mtimeMs >= cached.mtimeMs) return;
        byId.set(id, { mtimeMs: cached.mtimeMs, value: { agent: "codex", id, messages: cached.value.messages } });
      });
      return [...byId.values()].map((e) => e.value);
    },
  };
}
