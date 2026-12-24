#!/usr/bin/env node
"use strict";

// Launcher for `npx agentsessions`: boots the pre-built standalone Next server
// bound to localhost, then opens the browser once it's responding.
// `agentsessions export` and `agentsessions budgets` ask the running app when
// there is one, otherwise boot the same server headless, and exit.
// `agentsessions statusline` prints from a cached snapshot (bin/statusline.js).

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");

const args = process.argv.slice(2);
const COMMANDS = ["export", "budgets", "statusline"];
const command = COMMANDS.includes(args[0]) ? args[0] : "serve";

function flag(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

if (args.includes("-h") || args.includes("--help")) {
  console.log(`
  agentsessions — browse, resume and cost your coding-agent sessions

  Usage:
    agentsessions [--port <n>] [--no-open] [--online-pricing]
    agentsessions export [--format csv|json] [--since YYYY-MM-DD]
                         [--until YYYY-MM-DD] [--out <file>]
    agentsessions budgets [--json]
    agentsessions statusline

  Without installing, run: npx @paragtech31/agentsessions [command]
  To install: npm i -g @paragtech31/agentsessions

  Options:
    --port <n>         Port to listen on (default 4317)
    --no-open          Don't open the browser automatically
    --online-pricing   Fetch current model prices (LiteLLM) instead of using
                       ccusage's built-in price table

  export writes token and cost totals per day, agent, model, project and
  branch (no prompts, code or paths) to --out, or to stdout.

  budgets prints every budget with its spend and forecast for this period.

  statusline is for Claude Code's statusLine setting in ~/.claude/settings.json:
    "statusLine": { "type": "command", "command": "agentsessions statusline" }
  It prints today's spend and your budgets from a snapshot refreshed in the
  background, so it adds no delay to the agent.
`);
  process.exit(0);
}

// node:sqlite (OpenCode sessions) and zstd (compressed Codex logs) need
// Node 22.15+. Everything else still works on older runtimes.
const [major, minor] = process.versions.node.split(".").map(Number);
if (command !== "statusline" && (major < 22 || (major === 22 && minor < 15))) {
  console.warn(
    `  ! Node ${process.versions.node}: OpenCode sessions and compressed Codex logs need Node 22.15 or newer.`,
  );
}

const host = "127.0.0.1"; // localhost only — the tool reads local files, nothing is exposed
const standaloneDir = path.join(__dirname, "..", ".next", "standalone");
const serverPath = path.join(standaloneDir, "server.js");

// The packaged server can't see this package's node_modules, so hand it the
// pinned ccusage launcher directly.
function ccusagePath() {
  try {
    const pkg = require.resolve("ccusage/package.json", { paths: [__dirname] });
    const cli = path.join(path.dirname(pkg), "src", "cli.js");
    return fs.existsSync(cli) ? cli : undefined;
  } catch {
    return undefined;
  }
}

function serverEnv(port) {
  const env = { ...process.env, PORT: String(port), HOSTNAME: host };
  const cc = ccusagePath();
  if (cc && !env.AGENTSESSIONS_CCUSAGE) env.AGENTSESSIONS_CCUSAGE = cc;
  if (args.includes("--online-pricing")) env.AGENTSESSIONS_PRICING = "online";
  return env;
}

function startServer(port, stdio) {
  return spawn(process.execPath, [serverPath], {
    cwd: standaloneDir,
    env: serverEnv(port),
    stdio,
  });
}

// Resolves once `url` answers, or rejects after `timeoutMs`.
function waitFor(url, timeoutMs) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      http
        .get(url, (res) => {
          res.resume();
          resolve();
        })
        .on("error", () => {
          if (Date.now() - startedAt < timeoutMs) setTimeout(poll, 300);
          else reject(new Error(`server did not start within ${timeoutMs / 1000}s`));
        });
    };
    poll();
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function openBrowser(target) {
  const p = process.platform;
  try {
    if (p === "darwin") spawn("open", [target], { stdio: "ignore", detached: true }).unref();
    else if (p === "win32")
      spawn("cmd", ["/c", "start", "", target], { stdio: "ignore", detached: true }).unref();
    else spawn("xdg-open", [target], { stdio: "ignore", detached: true }).unref();
  } catch {
    /* opening the browser is best-effort */
  }
}

// While the app runs, other commands use it instead of booting their own
// server: cache/server.json says where it is.
const stateDir = () =>
  (process.env.AGENTSESSIONS_HOME && process.env.AGENTSESSIONS_HOME.trim()) ||
  path.join(require("node:os").homedir(), ".agentsessions");
const serverFile = () => path.join(stateDir(), "cache", "server.json");

function announceServer(port) {
  try {
    fs.mkdirSync(path.dirname(serverFile()), { recursive: true });
    fs.writeFileSync(serverFile(), JSON.stringify({ port: Number(port), pid: process.pid }) + "\n");
  } catch {
    /* other commands will boot their own server */
  }
}

function forgetServer() {
  try {
    const s = JSON.parse(fs.readFileSync(serverFile(), "utf8"));
    if (s.pid === process.pid) fs.rmSync(serverFile());
  } catch {
    /* already gone */
  }
}

function runningServer() {
  try {
    const s = JSON.parse(fs.readFileSync(serverFile(), "utf8"));
    process.kill(s.pid, 0); // throws if that process is gone
    return `http://${host}:${s.port}`;
  } catch {
    return null;
  }
}

function serve() {
  const port = flag("--port", process.env.PORT || "4317");
  const url = `http://${host}:${port}`;
  const server = startServer(port, "inherit");
  announceServer(port);
  server.on("exit", (code) => {
    forgetServer();
    process.exit(code ?? 0);
  });
  process.on("SIGINT", () => server.kill("SIGINT"));
  process.on("SIGTERM", () => server.kill("SIGTERM"));

  console.log(`\n  AgentSessions → ${url}\n  Press Ctrl+C to stop.\n`);

  if (!args.includes("--no-open")) {
    waitFor(url, 15000).then(() => openBrowser(url), () => {});
  }
}

function get(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode !== 200) reject(new Error(text));
          else resolve(text);
        });
      })
      .on("error", reject);
  });
}

// GET `pathname` from the running app, or from a headless server started
// for this one request.
async function request(pathname) {
  const running = runningServer();
  if (running) {
    try {
      return await get(running + pathname);
    } catch {
      /* stale server.json: fall through to a headless run */
    }
  }
  const port = await freePort();
  const base = `http://${host}:${port}`;
  const server = startServer(port, "ignore");
  const stop = () => server.kill("SIGTERM");
  process.on("SIGINT", stop);
  try {
    await waitFor(base, 30000);
    return await get(base + pathname);
  } finally {
    stop();
  }
}

async function exportUsage() {
  const format = flag("--format", "csv") === "json" ? "json" : "csv";
  const query = new URLSearchParams({ format });
  for (const name of ["since", "until"]) {
    const v = flag(`--${name}`);
    if (v) query.set(name, v);
  }
  const out = flag("--out");
  try {
    const body = await request(`/api/export?${query}`);
    if (out) {
      fs.writeFileSync(out, body);
      console.error(`  ✓ wrote ${out}`);
    } else {
      process.stdout.write(body);
    }
  } catch (err) {
    console.error(`  ✗ export failed: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}

// Every budget's status. --refresh only rewrites the status-line snapshot
// (the API does that on every call) and is what the status line starts.
async function budgets() {
  const refresh = args.includes("--refresh");
  try {
    const body = await request("/api/budgets");
    if (refresh) return;
    if (args.includes("--json")) return void process.stdout.write(body + "\n");
    const { money } = require("./statusline");
    const { report } = JSON.parse(body);
    if (report.todaySpent === null) {
      console.log("\n  Costs are unavailable: ccusage couldn't run.\n");
      return;
    }
    console.log(`\n  Today so far: ${money(report.todaySpent)}\n`);
    if (!report.statuses.length) {
      console.log("  No budgets yet. Add one on the Budgets page (agentsessions, then Budgets).\n");
      return;
    }
    const STATE = { ok: "on track", forecast: "forecast over", warn: "warning", over: "OVER", unknown: "no cost data" };
    const rows = report.statuses.map((s) => [
      s.label,
      `${money(s.spent)} of ${money(s.budget.amount)}`,
      s.ratio === null ? "" : `${Math.round(s.ratio * 100)}%`,
      s.forecast === null ? "" : `forecast ${money(s.forecast)}`,
      STATE[s.state] ?? s.state,
    ]);
    const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) console.log("  " + r.map((c, i) => (i === 2 ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("   "));
    console.log("");
  } catch (err) {
    if (!refresh) {
      console.error(`  ✗ budgets failed: ${err instanceof Error ? err.message : err}`);
      process.exitCode = 1;
    }
  } finally {
    if (refresh) fs.rmSync(path.join(stateDir(), "cache", "refresh.lock"), { force: true });
  }
}

if (command === "statusline") require("./statusline").run(__filename);
else if (command === "export") exportUsage();
else if (command === "budgets") budgets();
else serve();
