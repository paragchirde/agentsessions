// Helpers shared by the agent parsers: defensive JSON access, prompt cleanup,
// and the per-session usage accumulator.
import path from "node:path";
import type { DailyModelUsage, ModelStats, TokenStats } from "./types";

export type Json = Record<string, unknown>;

export function obj(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

export function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

export function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// Parse one JSONL line into an object, or null for blank/broken lines.
export function parseLine(line: string): Json | null {
  if (!line.trim()) return null;
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
}

// Pull plain text out of a message `content`, which is either a string or
// an array of content blocks ({type:"text", text})...
export function extractText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map(obj)
      .filter((b) => b?.type === "text" || b?.type === "input_text")
      .map((b) => b?.text)
      .filter((t): t is string => typeof t === "string");
    if (parts.length) return parts.join("\n");
  }
  return null;
}

// Agents inject a lot of non-human text into user turns: IDE context
// (<ide_selection>, <ide_opened_file>), slash-command stubs, local-command
// wrappers, system reminders, and ─── divider rules. Strip all of that so the
// preview we show is what the person actually typed.
export function cleanPromptText(text: string): string {
  let t = text;
  // Drop whole wrapper blocks (and their self-closing/standalone variants).
  t = t.replace(/<ide_[^>]*>[\s\S]*?<\/ide_[^>]*>/g, " ");
  t = t.replace(/<command-[^>]*>[\s\S]*?<\/command-[^>]*>/g, " ");
  t = t.replace(/<command-[^>]*>/g, " ");
  t = t.replace(/<local-command[^>]*>[\s\S]*?<\/local-command[^>]*>/g, " ");
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, " ");
  t = t.replace(/<environment_context>[\s\S]*?<\/environment_context>/g, " ");
  t = t.replace(/<[^>]+>/g, " "); // any stray tags
  t = t.replace(/[─━—-]{5,}/g, " "); // divider rules
  return t.replace(/\s+/g, " ").trim();
}

export function projectName(projectPath: string): string {
  return path.basename(projectPath) || projectPath;
}

// Group by local calendar day, matching ccusage's default timezone handling.
export function localDay(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const zeroTokens = (): TokenStats => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addTokens(into: TokenStats, from: TokenStats) {
  into.input += from.input;
  into.output += from.output;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
}

// Accumulates one session's usage into totals, per-model and per-day views.
// Synthetic/no-model bookkeeping turns count toward totals only.
export class UsageTally {
  readonly tokens = zeroTokens();
  readonly models: Record<string, ModelStats> = {};
  private readonly days = new Map<string, DailyModelUsage>();

  add(model: string | null, usage: TokenStats, timestamp: string | number | null) {
    addTokens(this.tokens, usage);
    if (!model || model === "<synthetic>") return;
    const ms = (this.models[model] ??= { ...zeroTokens(), messages: 0 });
    addTokens(ms, usage);
    ms.messages += 1;

    const date = timestamp != null ? localDay(timestamp) : "";
    if (!date) return;
    const key = `${date}\u0000${model}`;
    let d = this.days.get(key);
    if (!d) {
      d = { date, model, tokens: zeroTokens() };
      this.days.set(key, d);
    }
    addTokens(d.tokens, usage);
  }

  daily(): DailyModelUsage[] {
    return [...this.days.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model),
    );
  }
}

// The model behind most responses — used as the session's "primary" model.
export function topModel(counts: Map<string, number>): string | null {
  let best: string | null = null;
  let n = 0;
  for (const [model, c] of counts) {
    if (c > n) {
      n = c;
      best = model;
    }
  }
  return best;
}

// Message text kept for search: whitespace collapsed, and one very long
// message (a pasted log, a generated file) capped so it can't dominate memory.
export const MESSAGE_TEXT_CAP = 20_000;

export function searchText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > MESSAGE_TEXT_CAP ? t.slice(0, MESSAGE_TEXT_CAP) : t;
}
