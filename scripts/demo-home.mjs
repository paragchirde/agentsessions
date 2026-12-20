// Writes a synthetic home directory full of believable coding-agent history
// (Claude Code, Codex, OpenCode) for demos and README screenshots, so no
// real prompts, projects or costs ever end up in them.
//
//   node scripts/demo-home.mjs [outDir] [--end YYYY-MM-DD] [--days 180]
//   HOME="$PWD/.demo/home" node bin/cli.js --port 4318
//
// Seeded, so the same end date always produces the same data. Needs Node
// 22.15+ (node:sqlite for the OpenCode database).
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const outDir = path.resolve(args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? ".demo/home");
const DAYS = Number(flag("--days", "180"));
const endArg = flag("--end", null);
const END = endArg ? new Date(`${endArg}T18:00:00`) : new Date();

// ── deterministic randomness ─────────────────────────────────────────────
let seed = 0x5eed1e55;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
function weighted(entries) {
  const total = entries.reduce((n, [, w]) => n + w, 0);
  let r = rand() * total;
  for (const [v, w] of entries) if ((r -= w) < 0) return v;
  return entries[entries.length - 1][0];
}
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(["8", "9", "a", "b"])}${hex(3)}-${hex(12)}`;
const uuid7 = () => `019${hex(5)}-${hex(4)}-7${hex(3)}-${pick(["8", "9", "a", "b"])}${hex(3)}-${hex(12)}`;

// ── the made-up world ────────────────────────────────────────────────────
const ROOT = "/Users/demo/code";
const PROJECTS = [
  {
    name: "storefront",
    weight: 30,
    branches: ["main", "feat/checkout-v2", "fix/cart-totals", "feat/gift-cards"],
    prompts: [
      "Add Apple Pay to the checkout flow",
      "The cart total is off by one cent when a discount applies — find out why",
      "Split the product page into server and client components",
      "Write Playwright tests for the guest checkout",
      "Add gift card redemption to the payment step",
      "Make the search results page load faster",
      "Migrate the product grid to the new design tokens",
      "Add structured data to product pages for SEO",
      "Lazy-load reviews below the fold",
      "Fix the hydration warning on the account page",
      "Show estimated delivery dates at checkout",
      "Replace the carousel with a scroll-snap gallery",
    ],
  },
  {
    name: "billing-api",
    weight: 22,
    branches: ["main", "feat/usage-metering", "chore/node-22"],
    prompts: [
      "Add a webhook handler for failed Stripe payments",
      "Meter API usage per workspace and expose it on /v1/usage",
      "Upgrade the service to Node 22 and fix the type errors",
      "Retry invoice emails with exponential backoff",
      "Explain how proration works in our subscription code",
      "Add idempotency keys to the charge endpoint",
      "Write a migration that splits invoices by tax region",
      "Rate-limit the public API per API key",
      "Generate an OpenAPI spec from the route handlers",
    ],
  },
  {
    name: "mobile-app",
    weight: 15,
    branches: ["main", "feat/offline-sync"],
    prompts: [
      "Cache the feed for offline use and sync when back online",
      "Fix the keyboard covering the login form on Android",
      "Add push notification opt-in after the first order",
      "Cut the cold start time on older Android phones",
      "Add deep links for order tracking",
      "Fix the double tap needed on the checkout button in iOS",
    ],
  },
  {
    name: "design-system",
    weight: 12,
    branches: ["main", "feat/tokens-v3"],
    prompts: [
      "Generate dark-mode tokens from the light palette",
      "Add a Combobox component with keyboard navigation",
      "Audit our components for color contrast",
      "Write Storybook stories for the form components",
      "Make the Dialog component trap focus correctly",
    ],
  },
  {
    name: "data-pipeline",
    weight: 12,
    branches: ["main", "perf/batch-loader"],
    prompts: [
      "The nightly import takes 40 minutes; profile it and speed it up",
      "Add a dbt model for weekly active customers",
      "Backfill missing order events from the warehouse",
      "Alert when the import row count drops by half",
      "Deduplicate customers that signed up twice",
    ],
  },
  {
    name: "infra",
    weight: 9,
    branches: ["main", "ops/terraform-modules"],
    prompts: [
      "Move the staging database to a smaller instance class",
      "Write a Terraform module for the queue workers",
      "Why did yesterday's deploy roll back?",
      "Add a canary step to the deploy pipeline",
      "Rotate the database credentials without downtime",
    ],
  },
];
const FOLLOW_UPS = [
  "Now add tests for that",
  "Run the linter and fix what it finds",
  "Looks good. Can you also handle the empty state?",
  "Use the existing helper instead of a new one",
  "Commit this with a clear message",
  "Why did that test fail?",
  "Make it work on mobile too",
];
const CLAUDE_TOOLS = [["Read", 30], ["Bash", 22], ["Edit", 18], ["Grep", 10], ["Write", 6], ["Glob", 5], ["TodoWrite", 4], ["Task", 3], ["WebFetch", 2]];
const CODEX_TOOLS = [["exec_command", 70], ["apply_patch", 25], ["web_search", 5]];

// ── time ────────────────────────────────────────────────────────────────
function dayStart(offset) {
  const d = new Date(END.getFullYear(), END.getMonth(), END.getDate() - offset);
  return d;
}
const iso = (ms) => new Date(ms).toISOString();

// Each project works through its task list in a shuffled order, so the
// sessions next to each other in the list are about different things.
const queues = new Map();
function nextPrompt(project) {
  let q = queues.get(project.name);
  if (!q?.length) {
    q = [...project.prompts].sort(() => rand() - 0.5);
    queues.set(project.name, q);
  }
  return q.pop();
}

// The app sorts and ages sessions by file time; match the last message.
const touch = (file, ms) => utimesSync(file, new Date(ms), new Date(ms));

// ── writers ─────────────────────────────────────────────────────────────
rmSync(outDir, { recursive: true, force: true });
const claudeDir = path.join(outDir, ".claude", "projects");
const codexDir = path.join(outDir, ".codex");
const opencodeDir = path.join(outDir, ".local", "share", "opencode");
mkdirSync(claudeDir, { recursive: true });
mkdirSync(path.join(codexDir, "sessions"), { recursive: true });
mkdirSync(opencodeDir, { recursive: true });

let msgN = 0;
function claudeSession(project, branch, prompt, start, turns) {
  const sessionId = uuid();
  const cwd = `${ROOT}/${project.name}`;
  const dir = path.join(claudeDir, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const model = weighted([["claude-opus-5", 70], ["claude-sonnet-5", 30]]);
  const base = { sessionId, cwd, gitBranch: branch, version: "2.3.1", isSidechain: false };
  const lines = [];
  let t = start;
  let ctx = int(16_000, 24_000);
  let parent = null;
  const line = (extra) => {
    const uuidV = uuid();
    lines.push({ ...base, uuid: uuidV, parentUuid: parent, timestamp: iso(t), ...extra });
    parent = uuidV;
  };
  line({ type: "user", message: { role: "user", content: prompt } });
  lines.push({ type: "ai-title", sessionId, aiTitle: prompt.replace(/ —.*$/, "").slice(0, 60) });
  for (let i = 0; i < turns; i++) {
    t += int(4, 40) * 1000;
    if (i > 0 && rand() < 0.07) {
      line({ type: "user", message: { role: "user", content: pick(FOLLOW_UPS) } });
      t += int(20, 300) * 1000;
    }
    const write = int(600, 6500);
    const usage = {
      input_tokens: int(2, 40),
      output_tokens: rand() < 0.08 ? int(2500, 6000) : int(120, 1600),
      cache_read_input_tokens: ctx,
      cache_creation_input_tokens: write,
    };
    ctx += write;
    if (ctx > 170_000) ctx = int(28_000, 40_000); // auto-compaction
    const tools = rand() < 0.8 ? Array.from({ length: rand() < 0.25 ? 2 : 1 }, () => weighted(CLAUDE_TOOLS)) : [];
    const id = `msg_demo${++msgN}`;
    const content = [
      ...(tools.length && rand() < 0.5 ? [] : [{ type: "text", text: "Working on it." }]),
      ...tools.map((name, k) => ({ type: "tool_use", id: `tu_${msgN}_${k}`, name, input: {} })),
    ];
    line({ type: "assistant", message: { id, role: "assistant", model, content, usage }, requestId: `req_demo${msgN}` });
    for (const [k] of tools.entries()) {
      t += int(1, 8) * 1000;
      line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu_${msgN}_${k}`, content: "ok" }] } });
    }
    // A delegated subagent: a few cheap sidechain turns.
    if (tools.includes("Task")) {
      let sub = int(8_000, 14_000);
      for (let s = 0; s < int(3, 8); s++) {
        t += int(3, 12) * 1000;
        const sw = int(500, 3000);
        lines.push({
          ...base,
          isSidechain: true,
          uuid: uuid(),
          parentUuid: null,
          timestamp: iso(t),
          type: "assistant",
          message: {
            id: `msg_demo${++msgN}`,
            role: "assistant",
            model: "claude-haiku-4-5",
            content: [{ type: "tool_use", id: `tu_${msgN}_s`, name: pick(["Read", "Grep", "Glob"]), input: {} }],
            usage: { input_tokens: int(2, 20), output_tokens: int(80, 600), cache_read_input_tokens: sub, cache_creation_input_tokens: sw },
          },
          requestId: `req_demo${msgN}`,
        });
        sub += sw;
      }
    }
  }
  const file = path.join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  touch(file, t);
  return t;
}

function codexSession(project, branch, prompt, start, turns) {
  const id = uuid7();
  const d = new Date(start);
  const pad = (n) => String(n).padStart(2, "0");
  const dir = path.join(codexDir, "sessions", String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
  mkdirSync(dir, { recursive: true });
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  const cwd = `${ROOT}/${project.name}`;
  const model = weighted([["gpt-5.3-codex", 70], ["gpt-5.4", 30]]);
  let t = start;
  const lines = [
    { timestamp: iso(t), type: "session_meta", payload: { id, timestamp: iso(t), cwd, originator: "codex_cli_rs", cli_version: "0.112.0", model_provider: "openai", git: { branch } } },
    { timestamp: iso(t + 100), type: "turn_context", payload: { cwd, model } },
    { timestamp: iso(t + 200), type: "event_msg", payload: { type: "user_message", message: prompt } },
  ];
  const total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
  let ctx = int(9_000, 14_000);
  for (let i = 0; i < turns; i++) {
    t += int(5, 45) * 1000;
    if (i > 0 && rand() < 0.06) lines.push({ timestamp: iso(t), type: "event_msg", payload: { type: "user_message", message: pick(FOLLOW_UPS) } });
    const added = int(800, 5000);
    const last = { input_tokens: ctx + added, cached_input_tokens: ctx, output_tokens: int(150, 1800), reasoning_output_tokens: int(0, 600), total_tokens: 0 };
    last.total_tokens = last.input_tokens + last.output_tokens;
    for (const k of Object.keys(total)) total[k] += last[k];
    ctx += added;
    if (ctx > 200_000) ctx = int(20_000, 30_000);
    lines.push({ timestamp: iso(t), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { ...total }, last_token_usage: last, model_context_window: 258_400 } } });
    if (rand() < 0.75) {
      const call = `call_${++msgN}`;
      lines.push({ timestamp: iso(t + 100), type: "response_item", payload: { type: "function_call", name: weighted(CODEX_TOOLS), arguments: "{}", call_id: call } });
      lines.push({ timestamp: iso(t + 200), type: "response_item", payload: { type: "function_call_output", call_id: call, output: "ok" } });
    }
  }
  const file = path.join(dir, `rollout-${stamp}-${id}.jsonl`);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  touch(file, t);
  appendFileSync(path.join(codexDir, "session_index.jsonl"), JSON.stringify({ id, thread_name: prompt.slice(0, 60), updated_at: iso(t) }) + "\n");
  return t;
}

// OpenCode keeps everything in one SQLite database (schema as of 1.x).
const db = new DatabaseSync(path.join(opencodeDir, "opencode.db"));
db.exec(`
  CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text,
    icon_url text, icon_url_override text, icon_color text, time_created integer NOT NULL,
    time_updated integer NOT NULL, time_initialized integer, sandboxes text NOT NULL, commands text);
  CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text,
    slug text NOT NULL, directory text NOT NULL, path text, title text NOT NULL, version text NOT NULL,
    share_url text, summary_additions integer, summary_deletions integer, summary_files integer,
    summary_diffs text, metadata text, cost real DEFAULT 0 NOT NULL,
    tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL,
    tokens_reasoning integer DEFAULT 0 NOT NULL, tokens_cache_read integer DEFAULT 0 NOT NULL,
    tokens_cache_write integer DEFAULT 0 NOT NULL, revert text, permission text, agent text, model text,
    time_created integer NOT NULL, time_updated integer NOT NULL, time_compacting integer,
    time_archived integer);
  CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL,
    time_updated integer NOT NULL, data text NOT NULL);
  CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL,
    time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
`);
db.prepare("INSERT INTO project VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run("global", "/", null, null, null, null, null, 0, 0, null, "[]", null);
const addSession = db.prepare(
  `INSERT INTO session (id, project_id, slug, directory, title, version, model, time_created, time_updated)
   VALUES (?, 'global', ?, ?, ?, '1.22.0', ?, ?, ?)`,
);
const addMessage = db.prepare("INSERT INTO message VALUES (?,?,?,?,?)");
const addPart = db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)");

function opencodeSession(project, branch, prompt, start, turns) {
  const id = `ses_${hex(24)}`;
  const modelID = "claude-sonnet-5";
  const model = { providerID: "anthropic", modelID };
  let t = start;
  const msg = (role, data, parts = []) => {
    const mid = `msg_${hex(24)}`;
    addMessage.run(mid, id, t, t, JSON.stringify({ role, time: { created: t, completed: t + 1500 }, ...data }));
    parts.forEach((p, i) => addPart.run(`prt_${hex(24)}`, mid, id, t + i, t + i, JSON.stringify(p)));
  };
  msg("user", { agent: "build", model }, [{ type: "text", text: prompt }]);
  let ctx = int(12_000, 18_000);
  for (let i = 0; i < turns; i++) {
    t += int(5, 40) * 1000;
    const write = int(600, 4000);
    const tokens = { input: int(2, 30), output: int(150, 1500), reasoning: 0, cache: { read: ctx, write } };
    ctx += write;
    const parts = rand() < 0.7 ? [{ type: "tool", tool: pick(["read", "edit", "bash", "grep"]), callID: `c${++msgN}`, state: { status: "completed", input: {}, output: "ok" } }] : [];
    msg("assistant", { mode: "build", agent: "build", cost: 0, providerID: "anthropic", modelID, finish: "stop", tokens: { ...tokens, total: tokens.input + tokens.output + ctx } }, [...parts, { type: "text", text: "Done." }]);
  }
  addSession.run(id, pick(["brave-otter", "quiet-lake", "swift-heron", "amber-fox"]), `${ROOT}/${project.name}`, prompt.slice(0, 60), JSON.stringify(model), start, t);
  void branch;
  return t;
}

// ── a working history: ramping adoption, weekdays, two crunch weeks ──────
let sessions = 0;
for (let offset = DAYS - 1; offset >= 0; offset--) {
  const day = dayStart(offset);
  const progress = 1 - offset / DAYS; // 0 → 1 over the period
  const weekday = day.getDay();
  const weekend = weekday === 0 || weekday === 6;
  const crunch = (offset >= 38 && offset <= 44) || (offset >= 9 && offset <= 12);
  let p = (0.25 + 0.6 * progress) * (weekend ? 0.2 : 1);
  if (crunch) p = Math.min(1, p * 2);
  if (rand() > p) continue;
  const count = 1 + Math.floor(rand() * (1 + 2.5 * progress) * (crunch ? 2 : 1));
  let at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), int(8, 11), int(0, 59)).getTime();
  for (let s = 0; s < count; s++) {
    if (at > END.getTime() - 3_600_000) break;
    const project = weighted(PROJECTS.map((pr) => [pr, pr.weight]));
    const branch = weighted(project.branches.map((b, i) => [b, i === 0 ? 3 : 1]));
    const prompt = nextPrompt(project);
    // Most sessions are short; a few long ones carry most of the cost.
    const turns = rand() < 0.06 ? int(160, 420) : 4 + Math.floor(rand() ** 2.2 * (crunch ? 140 : 100));
    const agent = weighted([["claude", 66 + 10 * progress], ["codex", 24], ["opencode", 8]]);
    const end =
      agent === "claude"
        ? claudeSession(project, branch, prompt, at, turns)
        : agent === "codex"
          ? codexSession(project, branch, prompt, at, Math.ceil(turns * 0.7))
          : opencodeSession(project, branch, prompt, at, Math.ceil(turns * 0.6));
    at = end + int(10, 90) * 60_000;
    sessions++;
  }
}
db.close();

// A few budgets for the Budgets page and the status line.
const budgetsDir = path.join(outDir, ".agentsessions");
mkdirSync(budgetsDir, { recursive: true });
const project = (name) => ({ kind: "project", path: `/Users/demo/code/${name}`, name });
writeFileSync(
  path.join(budgetsDir, "budgets.json"),
  JSON.stringify(
    {
      budgets: [
        { id: "all-month", scope: { kind: "all" }, period: "month", amount: 90, warnAt: 80 },
        { id: "claude-day", scope: { kind: "agent", agent: "claude" }, period: "day", amount: 5, warnAt: 70 },
        { id: "storefront-week", scope: project("storefront"), period: "week", amount: 15, warnAt: 80 },
        { id: "infra-month", scope: project("infra"), period: "month", amount: 20, warnAt: 80 },
      ],
    },
    null,
    2,
  ) + "\n",
);
// The Plan page compares usage with a Max 5x subscription.
writeFileSync(path.join(budgetsDir, "plan.json"), JSON.stringify({ plan: "max5", customMonthly: null }, null, 2) + "\n");
console.log(`✓ ${sessions} sessions over ${DAYS} days → ${outDir}`);
