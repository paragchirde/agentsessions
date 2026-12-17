// Per-model prices, read from ccusage's own price table. ccusage has no
// command that prints prices, so we ask it to cost a tiny synthetic history:
// one session per (model, token type) with exactly PROBE_TOKENS tokens, in a
// throwaway HOME. Every price shown in the app therefore matches the costs on
// the Analytics page, and stays offline unless online pricing is enabled.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { parseSessionReport, pricingMode, resolveCcusage, type CcusageCommand } from "./ccusage";
import { processSingleton } from "@/lib/process-cache";
import type { ModelPrice } from "./types";

// Below the 200K-token threshold where some models switch to long-context rates.
const PROBE_TOKENS = 100_000;
const TYPES = [
  ["input_tokens", "input"],
  ["output_tokens", "output"],
  ["cache_read_input_tokens", "cacheRead"],
  ["cache_creation_input_tokens", "cacheWrite"],
] as const;

// Shared by every route, so prices are probed once per server process.
const known = processSingleton("modelPrices", () => new Map<string, ModelPrice | null>());

function probeSessionId(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

async function writeProbeHistory(home: string, models: string[]): Promise<void> {
  const dir = path.join(home, ".claude", "projects", "-agentsessions-price-probe");
  await fs.mkdir(dir, { recursive: true });
  let i = 0;
  for (const model of models) {
    for (const [field] of TYPES) {
      const sessionId = probeSessionId(i);
      const usage = Object.fromEntries(TYPES.map(([f]) => [f, f === field ? PROBE_TOKENS : 0]));
      const line = {
        type: "assistant",
        sessionId,
        timestamp: "2026-01-01T00:00:00.000Z",
        requestId: `probe-${i}`,
        message: { id: `probe-${i}`, model, content: [], usage },
      };
      await fs.writeFile(path.join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + "\n");
      i++;
    }
  }
}

function runIsolated(cmd: CcusageCommand, home: string, online: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      cmd.file,
      [...cmd.args, "session", "--json", online ? "--no-offline" : "--offline"],
      {
        // Minimal environment: only the probe history is visible to ccusage.
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          TZ: "UTC",
          CCUSAGE_TELEMETRY_DISABLED: "1",
          DO_NOT_TRACK: "1",
        } as unknown as NodeJS.ProcessEnv, // Next types require NODE_ENV
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

// Prices for the given model ids, as ccusage would charge them. null means
// ccusage has no price for that model. Results are cached for the process.
export async function modelPrices(
  models: string[],
  command: CcusageCommand | null = resolveCcusage(),
): Promise<Record<string, ModelPrice | null>> {
  const wanted = [...new Set(models.filter(Boolean))];
  const missing = wanted.filter((m) => !known.has(m));

  if (missing.length && command) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "agentsessions-prices-"));
    try {
      await writeProbeHistory(home, missing);
      const stdout = await runIsolated(command, home, pricingMode() === "online");
      if (stdout) {
        const report = parseSessionReport(JSON.parse(stdout));
        const byId = new Map(report.sessions.map((s) => [s.usageKey, s]));
        missing.forEach((model, m) => {
          const price: Partial<ModelPrice> = {};
          let priced = true;
          TYPES.forEach(([, key], t) => {
            const cost = byId.get(probeSessionId(m * TYPES.length + t))?.models[0]?.cost;
            if (cost === null || cost === undefined) priced = false;
            else price[key] = (cost / PROBE_TOKENS) * 1_000_000;
          });
          known.set(model, priced ? (price as ModelPrice) : null);
        });
      }
    } catch {
      // Leave these models unknown; the UI shows "no price".
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  }

  return Object.fromEntries(wanted.filter((m) => known.has(m)).map((m) => [m, known.get(m)!]));
}
