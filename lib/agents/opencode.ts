import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cleanPromptText,
  num,
  obj,
  projectName,
  searchText,
  str,
  topModel,
  UsageTally,
} from "./parse-utils";
import type { AgentAdapter, SessionMessage, SessionMessages, SessionSummary } from "./types";

// OpenCode (1.x) keeps everything in one SQLite database:
//   ${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db
// Tables used: session (metadata), message (role, model, tokens as JSON) and
// part (text and tool-call blocks as JSON). The database is opened read-only;
// OpenCode can keep running while we read it.

export function opencodeDbPath(
  env: Record<string, string | undefined> = process.env,
  home = os.homedir(),
): string {
  const dataHome = env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  return path.join(dataHome, "opencode", "opencode.db");
}

type Row = Record<string, unknown>;
type Database = {
  prepare(sql: string): { all(...params: unknown[]): Row[] };
  close(): void;
};

// node:sqlite is built in from Node 22.13 (unflagged). Loaded lazily so the
// rest of the app still runs on runtimes without it.
async function openReadOnly(file: string): Promise<Database | null> {
  try {
    await fs.access(file);
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(file, { readOnly: true }) as unknown as Database;
  } catch {
    return null;
  }
}

// OpenCode names untouched sessions "New session - <iso date>"; treat those
// as untitled so the prompt preview shows instead.
function realTitle(title: string | null): string | null {
  return title && !/^New session - \d{4}-/.test(title) ? title : null;
}

function parseJson(v: unknown) {
  if (typeof v !== "string") return null;
  try {
    return obj(JSON.parse(v));
  } catch {
    return null;
  }
}

export function createOpencodeAdapter(dbPath: string = opencodeDbPath()): AgentAdapter {
  return {
    id: "opencode",

    async listSessions() {
      const db = await openReadOnly(dbPath);
      if (!db) return [];
      try {
        const sessions = db
          .prepare(
            `select id, directory, title, version, time_created, time_updated
               from session where time_archived is null`,
          )
          .all();

        // Only the JSON fields we need, so large tool outputs never leave SQLite.
        const messages = db
          .prepare(
            `select session_id, id,
                    json_extract(data, '$.role') as role,
                    json_extract(data, '$.modelID') as model,
                    json_extract(data, '$.tokens') as tokens,
                    time_created
               from message order by time_created, id`,
          )
          .all();
        const parts = db
          .prepare(
            `select session_id, message_id,
                    json_extract(data, '$.type') as type,
                    json_extract(data, '$.text') as text,
                    json_extract(data, '$.tool') as tool,
                    json_extract(data, '$.synthetic') as synthetic
               from part
              where json_extract(data, '$.type') in ('text', 'tool')
              order by time_created, id`,
          )
          .all();

        const roleById = new Map<string, string>();
        const bySession = new Map<string, Row[]>();
        for (const m of messages) {
          roleById.set(String(m.id), String(m.role));
          const sid = String(m.session_id);
          (bySession.get(sid) ?? bySession.set(sid, []).get(sid)!).push(m);
        }
        const partsBySession = new Map<string, Row[]>();
        for (const p of parts) {
          const sid = String(p.session_id);
          (partsBySession.get(sid) ?? partsBySession.set(sid, []).get(sid)!).push(p);
        }

        const out: SessionSummary[] = [];
        for (const s of sessions) {
          const id = String(s.id);
          const msgs = bySession.get(id) ?? [];
          const tally = new UsageTally();
          const turnsByModel = new Map<string, number>();
          let userTurns = 0;
          let assistant = 0;
          let contextTokens = 0;

          for (const m of msgs) {
            if (m.role === "user") userTurns++;
            if (m.role !== "assistant") continue;
            assistant++;
            const t = parseJson(m.tokens);
            const cache = obj(t?.cache);
            const usage = {
              input: num(t?.input),
              output: num(t?.output),
              cacheRead: num(cache?.read),
              cacheWrite: num(cache?.write),
            };
            const model = str(m.model);
            tally.add(model, usage, num(m.time_created) || null);
            if (model) turnsByModel.set(model, (turnsByModel.get(model) ?? 0) + 1);
            if (usage.input + usage.cacheRead > 0) contextTokens = usage.input + usage.cacheRead;
          }

          const prompts: string[] = [];
          const tools: Record<string, number> = {};
          let toolCalls = 0;
          for (const p of partsBySession.get(id) ?? []) {
            if (p.type === "tool") {
              const name = str(p.tool) ?? "unknown";
              tools[name] = (tools[name] ?? 0) + 1;
              toolCalls++;
            } else if (roleById.get(String(p.message_id)) === "user" && !p.synthetic) {
              const text = cleanPromptText(str(p.text) ?? "");
              if (text) prompts.push(text);
            }
          }

          if (userTurns + assistant === 0) continue;
          const projectPath = str(s.directory) ?? "/";
          const created = num(s.time_created);
          const updated = num(s.time_updated) || created;
          out.push({
            agent: "opencode",
            id,
            usageKey: id,
            projectPath,
            projectRoot: projectPath,
            projectDirKey: projectPath,
            projectName: projectName(projectPath),
            title: realTitle(str(s.title)),
            firstPrompt: prompts[0] ?? null,
            lastPrompt: prompts[prompts.length - 1] ?? null,
            messageCount: userTurns + assistant,
            gitBranch: null,
            branches: [],
            worktrees: [],
            version: str(s.version),
            firstTimestamp: created ? new Date(created).toISOString() : null,
            lastTimestamp: updated ? new Date(updated).toISOString() : null,
            modifiedAt: updated,
            sizeBytes: 0,
            tokens: tally.tokens,
            models: tally.models,
            daily: tally.daily(),
            tools,
            toolCalls,
            contextTokens,
            primaryModel: topModel(turnsByModel),
            subagentCount: 0,
          });
        }
        return out;
      } catch {
        // Not a database, or a schema this version doesn't know.
        return [];
      } finally {
        db.close();
      }
    },

    async listMessages() {
      const db = await openReadOnly(dbPath);
      if (!db) return [];
      try {
        // Text parts only, joined to their message's role; archived sessions
        // stay hidden as they do in the list.
        const rows = db
          .prepare(
            `select p.session_id as session_id,
                    json_extract(m.data, '$.role') as role,
                    json_extract(p.data, '$.text') as text,
                    json_extract(p.data, '$.synthetic') as synthetic,
                    p.time_created as at
               from part p
               join message m on m.id = p.message_id
               join session s on s.id = p.session_id
              where json_extract(p.data, '$.type') = 'text' and s.time_archived is null
              order by p.time_created, p.id`,
          )
          .all();
        const bySession = new Map<string, SessionMessage[]>();
        for (const r of rows) {
          const role = r.role === "user" || r.role === "assistant" ? r.role : null;
          if (!role || r.synthetic) continue;
          const raw = str(r.text) ?? "";
          const text = searchText(role === "user" ? cleanPromptText(raw) : raw);
          if (!text) continue;
          const sid = String(r.session_id);
          const at = num(r.at) ? new Date(num(r.at)).toISOString() : null;
          (bySession.get(sid) ?? bySession.set(sid, []).get(sid)!).push({ role, text, at });
        }
        return [...bySession].map(([id, messages]): SessionMessages => ({ agent: "opencode", id, messages }));
      } catch {
        return [];
      } finally {
        db.close();
      }
    },
  };
}
