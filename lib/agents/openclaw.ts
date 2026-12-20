import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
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
} from "./parse-utils";
import type { AgentAdapter, SessionMessage, SessionSummary } from "./types";

// OpenClaw (a chat-driven personal agent) keeps one JSONL transcript per
// session at:
//   ${OPENCLAW_STATE_DIR:-~/.openclaw}/agents/<agent>/sessions/<uuid>.jsonl
// Lines are {type, id, parentId, timestamp, ...}: a `session` header (cwd),
// `model_change` events, and `message` lines whose message.role is user,
// assistant (with a usage block) or toolResult. Deleted sessions are renamed
// to *.jsonl.deleted.<date> and skipped. Sessions belong to chat channels, so
// there is no resume command: they are browse-only.

export function openclawStateDir(
  env: Record<string, string | undefined> = process.env,
  home = os.homedir(),
): string {
  return env.OPENCLAW_STATE_DIR?.trim() || path.join(home, ".openclaw");
}

async function parseTranscript(filePath: string) {
  const raw = await fs.readFile(filePath, "utf8");
  const tally = new UsageTally();
  const turnsByModel = new Map<string, number>();
  const tools: Record<string, number> = {};
  let toolCalls = 0;
  let id: string | null = null;
  let cwd: string | null = null;
  let model: string | null = null;
  let firstPrompt: string | null = null;
  let lastPrompt: string | null = null;
  let firstTimestamp: string | null = null;
  let lastTimestamp: string | null = null;
  let userTurns = 0;
  let assistant = 0;
  let contextTokens = 0;

  for (const line of raw.split("\n")) {
    const o = parseLine(line);
    if (!o) continue;
    const ts = str(o.timestamp);
    if (ts) {
      firstTimestamp ??= ts;
      lastTimestamp = ts;
    }
    if (o.type === "session") {
      id ??= str(o.id);
      cwd ??= str(o.cwd);
      continue;
    }
    if (o.type === "model_change") {
      model = str(o.modelId) ?? model;
      continue;
    }
    if (o.type !== "message") continue;
    const msg = obj(o.message);
    const role = str(msg?.role);
    if (role === "user") {
      userTurns++;
      const text = cleanPromptText(extractText(msg?.content) ?? "");
      if (text) {
        firstPrompt ??= text;
        lastPrompt = text;
      }
    } else if (role === "assistant") {
      assistant++;
      const m = str(msg?.model) ?? model;
      const u = obj(msg?.usage);
      if (u) {
        const usage = {
          input: num(u.input),
          output: num(u.output),
          cacheRead: num(u.cacheRead),
          cacheWrite: num(u.cacheWrite),
        };
        tally.add(m, usage, ts);
        if (usage.input + usage.cacheRead > 0) contextTokens = usage.input + usage.cacheRead;
      }
      if (m) turnsByModel.set(m, (turnsByModel.get(m) ?? 0) + 1);
      for (const b of Array.isArray(msg?.content) ? msg.content : []) {
        const block = obj(b);
        if (block?.type !== "toolCall") continue;
        const name = str(block.name) ?? "unknown";
        tools[name] = (tools[name] ?? 0) + 1;
        toolCalls++;
      }
    }
  }

  return {
    id, cwd, firstPrompt, lastPrompt, firstTimestamp, lastTimestamp,
    userTurns, assistant, contextTokens, tally, turnsByModel, tools, toolCalls,
  };
}

const fileCache = createFileCache(parseTranscript, "openclaw.sessions");

// Prompts and replies, for message search.
async function parseTranscriptMessages(filePath: string): Promise<SessionMessage[]> {
  const out: SessionMessage[] = [];
  await forEachLine(filePath, (line) => {
    const o = parseLine(line);
    if (o?.type !== "message") return;
    const msg = obj(o.message);
    const role = str(msg?.role);
    if (role !== "user" && role !== "assistant") return;
    const content = extractText(msg?.content) ?? "";
    const text = searchText(role === "user" ? cleanPromptText(content) : content);
    if (text) out.push({ role, text, at: str(o.timestamp) });
  });
  return out;
}

const messageCache = createFileCache(parseTranscriptMessages, "openclaw.messages");

// Live transcripts under every agent's sessions/ directory.
async function transcriptFiles(stateDir: string): Promise<string[]> {
  const agentsDir = path.join(stateDir, "agents");
  let agents: string[];
  try {
    agents = await fs.readdir(agentsDir);
  } catch {
    return [];
  }
  return (
    await Promise.all(
      agents.map(async (a) => {
        const dir = path.join(agentsDir, a, "sessions");
        try {
          return (await fs.readdir(dir)).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(dir, f));
        } catch {
          return [];
        }
      }),
    )
  ).flat();
}

export function createOpenclawAdapter(stateDir: string = openclawStateDir()): AgentAdapter {
  return {
    id: "openclaw",

    async listSessions() {
      const files = await transcriptFiles(stateDir);

      const out: SessionSummary[] = [];
      const scan = trackScan("openclaw", files.length);
      for (const file of files) {
        const cached = await fileCache.get(file).catch(() => null);
        scan.tick();
        if (!cached) continue;
        const p = cached.value;
        if (p.userTurns + p.assistant === 0) continue;
        const id = path.basename(file, ".jsonl");
        const projectPath = p.cwd ?? stateDir;
        out.push({
          agent: "openclaw",
          id,
          usageKey: id,
          projectPath,
          projectRoot: projectPath,
          projectDirKey: projectPath,
          projectName: projectName(projectPath),
          title: null,
          firstPrompt: p.firstPrompt,
          lastPrompt: p.lastPrompt,
          messageCount: p.userTurns + p.assistant,
          gitBranch: null,
          branches: [],
          worktrees: [],
          version: null,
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
          primaryModel: topModel(p.turnsByModel),
          subagentCount: 0,
        });
      }
      scan.end();
      return out;
    },

    async listMessages() {
      const files = await transcriptFiles(stateDir);
      const found = await mapLimit(files, 8, async (file) => {
        const cached = await messageCache.get(file).catch(() => null);
        if (!cached?.value.length) return null;
        return { agent: "openclaw" as const, id: path.basename(file, ".jsonl"), messages: cached.value };
      });
      return found.filter((m) => m !== null);
    },
  };
}
