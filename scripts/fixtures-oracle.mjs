// Regenerates fixtures/ccusage/*.json by running the pinned ccusage against
// fixtures/home. These outputs are the "oracle" our tests compare against:
// whatever ccusage reports for the fixtures is treated as ground truth.
//
//   node scripts/fixtures-oracle.mjs
//
// HOME is pointed at the fixtures so ccusage never sees real logs, telemetry
// is disabled for these runs only, and --offline uses ccusage's embedded
// pricing so the output is reproducible.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const CCUSAGE_VERSION = "20.1.3";

const root = process.cwd();
const home = path.join(root, "fixtures", "home");
const outDir = path.join(root, "fixtures", "ccusage");
mkdirSync(outDir, { recursive: true });

const env = {
  PATH: process.env.PATH,
  HOME: home,
  // Keep npx's cache and logs out of fixtures/home (HOME points there).
  npm_config_cache: path.join(os.tmpdir(), "agentsessions-oracle-npm"),
  CCUSAGE_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  TZ: "UTC",
};

const reports = {
  "session.json": ["session", "--json", "--offline"],
  "daily.json": ["daily", "--json", "--by-agent", "--offline"],
  // The Analytics period filter: ccusage cuts each session to the window.
  "session-since-2026-12-01.json": ["session", "--json", "--offline", "--since", "20261201"],
  // The Plan page: Claude Code's 5-hour windows, gaps included.
  "blocks.json": ["blocks", "--json", "--offline"],
};

for (const [file, args] of Object.entries(reports)) {
  const stdout = execFileSync(
    "npx",
    ["-y", `ccusage@${CCUSAGE_VERSION}`, ...args],
    { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  // Re-serialize so the committed file is stable and diffable.
  const json = JSON.parse(stdout);
  writeFileSync(path.join(outDir, file), JSON.stringify(json, null, 2) + "\n");
  console.log(`✓ fixtures/ccusage/${file}`);
}
