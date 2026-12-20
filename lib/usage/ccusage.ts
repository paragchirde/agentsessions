// Server-only wrapper around the pinned ccusage CLI. ccusage is a native
// binary, so it runs as a child process and its JSON output is checked
// before use: a ccusage upgrade that changes the shape fails here (and in
// tests/ccusage-contract.test.ts) instead of rendering wrong numbers.
//
// Privacy: telemetry is disabled for every run, and pricing uses ccusage's
// embedded price table (--offline) unless AGENTSESSIONS_PRICING=online.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { TokenStats } from "@/lib/agents/types";
import { processSingleton } from "@/lib/process-cache";
import type { CcusageFailure, DayUsage, ModelUsage, SessionUsage, UsageBlock } from "./types";

// Must match the exact version in package.json (checked by a test).
export const CCUSAGE_VERSION = "20.1.3";

export type CcusageCommand = { file: string; args: string[] };

export type CcusageResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: CcusageFailure; detail: string };

type Env = Record<string, string | undefined>;

function toCommand(p: string): CcusageCommand {
  // The npm package's entry point is a JS launcher for the native binary.
  return p.endsWith(".js") ? { file: process.execPath, args: [p] } : { file: p, args: [] };
}

function findOnPath(name: string, env: Env): string | null {
  const exts = process.platform === "win32" ? [".exe"] : [""];
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

// Lookup order: the path bin/cli.js hands the packaged server, the project's
// own node_modules (dev), then a ccusage on PATH.
export function resolveCcusage(env: Env = process.env, cwd = process.cwd()): CcusageCommand | null {
  const explicit = env.AGENTSESSIONS_CCUSAGE?.trim();
  if (explicit) return toCommand(explicit);
  const local = path.join(cwd, "node_modules", "ccusage", "src", "cli.js");
  if (existsSync(local)) return toCommand(local);
  const onPath = findOnPath("ccusage", env);
  return onPath ? toCommand(onPath) : null;
}

export function pricingMode(env: Env = process.env): "offline" | "online" {
  return env.AGENTSESSIONS_PRICING === "online" ? "online" : "offline";
}

type RunOptions = { env: Env; timeoutMs: number };

function run(cmd: CcusageCommand, args: string[], opts: RunOptions): Promise<CcusageResult<string>> {
  return new Promise((resolve) => {
    execFile(
      cmd.file,
      [...cmd.args, ...args],
      {
        env: {
          ...opts.env,
          CCUSAGE_TELEMETRY_DISABLED: "1",
          DO_NOT_TRACK: "1",
          NO_COLOR: "1",
        } as unknown as NodeJS.ProcessEnv, // Next types require NODE_ENV
        encoding: "utf8",
        timeout: opts.timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) return resolve({ ok: true, data: stdout });
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        const detail = (String(stderr).trim() || e.message).slice(0, 400);
        if (e.code === "ENOENT") return resolve({ ok: false, reason: "missing", detail });
        if (e.killed) return resolve({ ok: false, reason: "timeout", detail: `no result after ${opts.timeoutMs / 1000}s` });
        // The npm launcher exits 1 when its platform binary isn't installed.
        if (/native (package|binary)/i.test(detail)) return resolve({ ok: false, reason: "missing", detail });
        resolve({ ok: false, reason: "exit", detail });
      },
    );
  });
}

// ── JSON shape checks ────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

class ShapeError extends Error {}

function need<T>(v: T | null | undefined, what: string): T {
  if (v === null || v === undefined) throw new ShapeError(what);
  return v;
}

function tokensOf(o: Json, where: string): TokenStats {
  const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"] as const;
  for (const f of fields) if (!isNum(o[f])) throw new ShapeError(`${where}.${f} is not a number`);
  return {
    input: o.inputTokens as number,
    output: o.outputTokens as number,
    cacheRead: o.cacheReadTokens as number,
    cacheWrite: o.cacheCreationTokens as number,
  };
}

function modelsOf(v: unknown, where: string): ModelUsage[] {
  if (!Array.isArray(v)) throw new ShapeError(`${where}.modelBreakdowns is not an array`);
  return v.map((m, i) => {
    if (!isObj(m) || typeof m.modelName !== "string") throw new ShapeError(`${where}.modelBreakdowns[${i}]`);
    if (!isNum(m.cost)) throw new ShapeError(`${where}.modelBreakdowns[${i}].cost`);
    return {
      model: m.modelName,
      tokens: tokensOf(m, `${where}.modelBreakdowns[${i}]`),
      // ccusage reports cost 0 plus missingPricing for models it can't price.
      cost: m.missingPricing === true ? null : m.cost,
    };
  });
}

export type SessionReport = { sessions: SessionUsage[]; unpricedModels: string[] };

export function parseSessionReport(json: unknown): SessionReport {
  if (!isObj(json) || !Array.isArray(json.session) || !isObj(json.totals)) {
    throw new ShapeError("expected {session: [], totals: {}}");
  }
  const unpriced = new Set<string>();
  if (Array.isArray(json.totals.unpricedModels)) {
    for (const m of json.totals.unpricedModels) if (typeof m === "string") unpriced.add(m);
  }
  const sessions = json.session.map((r, i): SessionUsage => {
    const where = `session[${i}]`;
    if (!isObj(r)) throw new ShapeError(where);
    const agent = need(typeof r.agent === "string" ? r.agent : null, `${where}.agent`);
    const usageKey = need(typeof r.period === "string" ? r.period : null, `${where}.period`);
    if (!isNum(r.totalCost)) throw new ShapeError(`${where}.totalCost`);
    const models = modelsOf(r.modelBreakdowns, where);
    for (const m of models) if (m.cost === null) unpriced.add(m.model);
    const meta = isObj(r.metadata) ? r.metadata : {};
    return {
      agent,
      usageKey,
      lastActivity: typeof meta.lastActivity === "string" ? meta.lastActivity : null,
      tokens: tokensOf(r, where),
      cost: r.totalCost,
      models,
    };
  });
  return { sessions, unpricedModels: [...unpriced].sort() };
}

export function parseDailyReport(json: unknown): DayUsage[] {
  if (!isObj(json) || !Array.isArray(json.daily)) throw new ShapeError("expected {daily: []}");
  return json.daily.map((d, i): DayUsage => {
    const where = `daily[${i}]`;
    if (!isObj(d) || typeof d.period !== "string") throw new ShapeError(`${where}.period`);
    if (!isNum(d.totalCost)) throw new ShapeError(`${where}.totalCost`);
    const agents = Array.isArray(d.agents) ? d.agents : [];
    return {
      date: d.period,
      tokens: tokensOf(d, where),
      cost: d.totalCost,
      agents: agents.map((a, j) => {
        if (!isObj(a) || typeof a.agent !== "string" || !isNum(a.totalCost)) {
          throw new ShapeError(`${where}.agents[${j}]`);
        }
        return { agent: a.agent, tokens: tokensOf(a, `${where}.agents[${j}]`), cost: a.totalCost };
      }),
    };
  });
}

// `ccusage blocks --json`. Gap entries (idle stretches between windows) are
// dropped; tokenCounts uses longer field names than the other reports.
export function parseBlocksReport(json: unknown): UsageBlock[] {
  if (!isObj(json) || !Array.isArray(json.blocks)) throw new ShapeError("expected {blocks: []}");
  const out: UsageBlock[] = [];
  json.blocks.forEach((b, i) => {
    const where = `blocks[${i}]`;
    if (!isObj(b)) throw new ShapeError(where);
    if (b.isGap === true) return;
    if (typeof b.startTime !== "string" || typeof b.endTime !== "string") throw new ShapeError(`${where}.startTime`);
    if (!isNum(b.costUSD) || !isNum(b.totalTokens)) throw new ShapeError(`${where}.costUSD`);
    const t = isObj(b.tokenCounts) ? b.tokenCounts : null;
    if (!t) throw new ShapeError(`${where}.tokenCounts`);
    const n = (k: string) => {
      if (!isNum(t[k])) throw new ShapeError(`${where}.tokenCounts.${k}`);
      return t[k] as number;
    };
    const burn = isObj(b.burnRate) && isNum(b.burnRate.costPerHour) && isNum(b.burnRate.tokensPerMinute)
      ? { costPerHour: b.burnRate.costPerHour, tokensPerMinute: b.burnRate.tokensPerMinute }
      : null;
    const p = b.projection;
    const projection =
      isObj(p) && isNum(p.totalCost) && isNum(p.totalTokens) && isNum(p.remainingMinutes)
        ? { cost: p.totalCost, totalTokens: p.totalTokens, remainingMinutes: p.remainingMinutes }
        : null;
    out.push({
      start: b.startTime,
      end: b.endTime,
      lastActivity: typeof b.actualEndTime === "string" ? b.actualEndTime : null,
      active: b.isActive === true,
      cost: b.costUSD,
      tokens: {
        input: n("inputTokens"),
        output: n("outputTokens"),
        cacheRead: n("cacheReadInputTokens"),
        cacheWrite: n("cacheCreationInputTokens"),
      },
      totalTokens: b.totalTokens,
      models: Array.isArray(b.models) ? b.models.filter((m): m is string => typeof m === "string") : [],
      burn,
      projection,
    });
  });
  return out;
}

function parseWith<T>(raw: CcusageResult<string>, parse: (json: unknown) => T): CcusageResult<T> {
  if (!raw.ok) return raw;
  let json: unknown;
  try {
    json = JSON.parse(raw.data);
  } catch {
    return { ok: false, reason: "bad-json", detail: raw.data.slice(0, 200) };
  }
  try {
    return { ok: true, data: parse(json) };
  } catch (e) {
    if (e instanceof ShapeError) {
      return { ok: false, reason: "bad-shape", detail: `unexpected ccusage JSON: ${e.message}` };
    }
    throw e;
  }
}

// ── Client ───────────────────────────────────────────────────────────────

// `since` = YYYY-MM-DD; omitted = all time. ccusage filters entries, not
// sessions, so a session that started earlier counts only its usage since.
export interface CcusageClient {
  sessions(since?: string): Promise<CcusageResult<SessionReport>>;
  daily(since?: string): Promise<CcusageResult<DayUsage[]>>;
  blocks(since?: string): Promise<CcusageResult<UsageBlock[]>>; // Claude Code's 5-hour windows
  version(): Promise<string | null>;
}

export type CcusageClientOptions = {
  command?: CcusageCommand | null; // default: resolveCcusage()
  env?: Env;
  timeoutMs?: number;
  ttlMs?: number; // how long a result is reused across requests
};

export function createCcusageClient(opts: CcusageClientOptions = {}): CcusageClient {
  const env = opts.env ?? process.env;
  const command = opts.command === undefined ? resolveCcusage(env) : opts.command;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const ttlMs = opts.ttlMs ?? 30_000;
  const offline = pricingMode(env) === "offline" ? "--offline" : "--no-offline";
  type Entry = {
    at: number;
    result: Promise<CcusageResult<unknown>>;
    settled?: CcusageResult<unknown>; // set once result resolves
    refreshing?: boolean;
  };
  const cache = new Map<string, Entry>();
  let versionPromise: Promise<string | null> | null = null;

  function start(key: string, load: () => Promise<CcusageResult<unknown>>): Entry {
    const entry: Entry = { at: Date.now(), result: load() };
    entry.result.then((r) => (entry.settled = r)).catch(() => {});
    cache.set(key, entry);
    return entry;
  }

  // Concurrent page loads share one run; results are fresh for ttlMs. After
  // that a good result is still served at once while a new run replaces it
  // in the background, so opening another tab never waits on ccusage again.
  function cached<T>(key: string, load: () => Promise<CcusageResult<T>>): Promise<CcusageResult<T>> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.result as Promise<CcusageResult<T>>;
    if (hit?.settled?.ok) {
      if (!hit.refreshing) {
        hit.refreshing = true;
        const next = load();
        next.then(
          (r) => {
            if (cache.get(key) !== hit) return;
            if (r.ok) cache.set(key, { at: Date.now(), result: next, settled: r });
            else hit.refreshing = false; // keep the last good result; retry on the next request
          },
          () => (hit.refreshing = false),
        );
      }
      return hit.result as Promise<CcusageResult<T>>;
    }
    return start(key, load).result as Promise<CcusageResult<T>>;
  }

  async function report<T>(args: string[], parse: (json: unknown) => T): Promise<CcusageResult<T>> {
    if (!command) {
      return { ok: false, reason: "missing", detail: "ccusage is not installed (not in node_modules or on PATH)" };
    }
    return parseWith(await run(command, [...args, "--json", offline], { env, timeoutMs }), parse);
  }

  const sinceArgs = (since?: string) => (since ? ["--since", since.replaceAll("-", "")] : []);

  return {
    sessions: (since) =>
      cached(`session:${since ?? "all"}`, () => report(["session", ...sinceArgs(since)], parseSessionReport)),
    daily: (since) =>
      cached(`daily:${since ?? "all"}`, () =>
        report(["daily", "--by-agent", ...sinceArgs(since)], parseDailyReport),
      ),
    blocks: (since) =>
      cached(`blocks:${since ?? "all"}`, () => report(["blocks", ...sinceArgs(since)], parseBlocksReport)),
    version() {
      versionPromise ??= command
        ? run(command, ["--version"], { env, timeoutMs }).then((r) =>
            r.ok ? (r.data.match(/\d+\.\d+\.\d+/)?.[0] ?? null) : null,
          )
        : Promise.resolve(null);
      return versionPromise;
    },
  };
}

// One client per server process, so its result cache spans requests and
// every route (see processSingleton).
export function defaultCcusageClient(): CcusageClient {
  return processSingleton("ccusage.client", () => createCcusageClient());
}
