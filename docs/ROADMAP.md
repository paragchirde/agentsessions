# AgentSessions roadmap

AgentSessions is growing from a Claude Code session browser into a local
session manager for every coding agent that keeps its history on disk, with
accurate token and cost accounting from [ccusage](https://github.com/ccusage/ccusage).

## Architecture

```
          ┌──────────── Presentation ────────────┐
          │  Sessions · Analytics · Launch · API  │
          └──────────────────┬───────────────────┘
                     Query / aggregation            rollups by project, branch, agent, day
               ┌─────────────┴─────────────┐
      Metadata plane                Accounting plane
   (what happened: ours)         (what it cost: ccusage)
   AgentAdapter[]                UsageProvider
   claude · codex · …            ccusage → fallback: local parser
               └─────── join on (agent, usageKey) ───────┘
                      Index cache (mtime-keyed)
                      Raw logs on disk
                                ┆
                      [later] Export/Sync boundary  allowlisted fields only
```

- **Two planes, one join key.** AgentSessions owns metadata (titles, prompts,
  branch, tools, context size). ccusage owns accounting (tokens, cost).
  Neither computes the other's data, except the local parser as a degraded
  fallback when ccusage is unavailable.
- **Capability flags, not agent checks.** Each adapter declares what it
  supports (`browse`, `resume`, `fork`, `crossModel`). The UI reads the flags
  and never branches on `agent === "…"`.
- **Two kinds of support per agent.** Cost comes free from ccusage for about
  25 agents. Browsing and resuming needs an adapter per agent, and the effort
  depends on how that agent stores its data.

## Phases

Each phase ships on its own and leaves the app working.

### Phase 0: Safety net ✅
- vitest, synthetic fixtures in `fixtures/home`, golden snapshots of the
  current parser output.
- `tests/known-bugs.test.ts` encodes each parser bug as an `it.fails`. A fix
  turns it red, which is the signal to flip it to `it`.
- The ccusage oracle (`npm run fixtures:oracle`) runs the pinned ccusage
  against the fixtures. Its output is ground truth for the tests.
- The contract test pins the ccusage JSON shape we depend on.

**Exit:** tests green in CI.

### Phase 1: Adapter seam and parser correctness ✅
- `lib/agents/types.ts`: the `AgentAdapter` contract, `SessionSummary` (now
  with `agent`, `usageKey` and `subagentCount`), and the client-safe
  capability table `AGENTS`.
- `lib/agents/claude.ts`: the Claude parser, fixed:
  1. **De-duplication** uses the same keys as ccusage. With a `requestId`:
     `message.id + requestId`, last line wins (early lines can be partial
     streaming snapshots). Without one: a line continues its parent's response
     when `parentUuid` points at a line with the same `message.id`, otherwise
     it is keyed by session + timestamp.
  2. **Subagents**: `<id>/subagents/*.jsonl` and inline `isSidechain` lines
     count toward the session's tokens, models and tool calls, but not toward
     its prompts, turns, context size or primary model.
  3. **Roots**: `CLAUDE_CONFIG_DIR` (comma-separated) when set, otherwise
     `~/.config/claude/projects` and `~/.claude/projects`. Directories reached
     twice through symlinks are scanned once.
- `lib/agents/file-cache.ts`: per-file parse cache keyed on `(mtime, size)`.
- `lib/sessions.ts` keeps its public API and merges every adapter's sessions.

**Known divergence from ccusage:** proxy backends with no `requestId` write a
partial snapshot (`{input_tokens, output_tokens: 0}` only) before the final
usage. We count that as one response. ccusage 20.1.3 counts both lines,
double-counting the input (about 3.5% of the affected session). Fixture
session `66666666…` pins both numbers.

**Verified:** on a real machine, 15 of 17 sessions match ccusage exactly. The
other 2 differ only because of the divergence above.

### Phase 2: Accounting plane (ccusage) ✅
- `lib/usage/ccusage.ts`: the pinned binary run as an untrusted child
  process — `execFile` with no shell, 60s timeout, 64 MB output cap, a shape
  check on every report, a 30s result cache shared by concurrent requests,
  `--offline` pricing and `CCUSAGE_TELEMETRY_DISABLED=1` on every run.
  Failures come back typed: `missing`, `timeout`, `exit`, `bad-json`,
  `bad-shape`.
- Binary lookup: `AGENTSESSIONS_CCUSAGE` (set by `bin/cli.js` for the packaged
  server), then `node_modules/ccusage`, then `PATH`.
- Uses the unified `ccusage session` / `daily --by-agent` reports (all agents,
  keyed by `period`), not the Claude-only `ccusage claude …` shapes.
- `lib/usage/report.ts` picks the source: ccusage when both reports succeed,
  otherwise local token counts with `degraded` set; the UI shows a banner from
  it. A different installed ccusage version adds a warning.
- Unpriced models: ccusage marks them `missingPricing` with cost 0; we turn
  that into `cost: null` so they are listed, never counted as free.

### Phase 3: Query layer and Analytics ✅
- `lib/query/analytics.ts`: one pure function joins sessions to usage on
  `(agent, usageKey)` and builds every view: totals, by model, agent, project,
  branch, tool and day. Usage with no listable session (deleted or archived
  transcripts, agents without an adapter) goes to Unattributed, so every
  breakdown adds up to the total (tested).
- The Analytics page shows cost first when ccusage is available, tokens
  otherwise, plus the agents found on the machine and the export panel.
- The `setState`-in-effect lint errors are gone: localStorage and the theme
  class are read through `useSyncExternalStore`.
- One period filter (`?period=7d|30d|90d|12m|all`) scopes every number. The
  per-session report comes from `ccusage session --since`, which cuts each
  session to the window, so breakdowns add up to the period total (tested).
- Each chart is chosen for its question (`lib/query/stats.ts`,
  `lib/query/buckets.ts`): stacked columns with an average line, a quartile
  calendar heatmap, tokens-vs-spend by token type (per-type prices scaled to
  ccusage's cost), and session cost as two histograms on one log axis
  instead of a mean that the long tail distorts.
- The Sessions page is one list across agents, newest first, with each
  session's ccusage cost (`getSessionCosts`, streamed in after the list
  renders), filters and the selected session in the URL, and a details pane
  with the resume command.

### Phase 4: Agent adapter rollout ✅
Research notes for every agent are in [agents.md](agents.md).

| Agent | Status |
|---|---|
| Codex | Adapter: live, archived and `.jsonl.zst` rollouts, thread titles, resume |
| OpenCode | Adapter: SQLite via `node:sqlite`, resume and fork |
| OpenClaw | Adapter: browse only (sessions belong to chat channels) |
| Gemini CLI, Antigravity, Copilot CLI, others | Cost only via ccusage; no local data to build an adapter against yet |
| Warp, Cursor | Detected; history isn't stored locally |

`engines` is now `>=22.15`. `bin/cli.js` warns on older Node; there the
OpenCode adapter returns nothing and `.zst` rollouts are skipped.

### Phase 5: Team edition — local half ✅
- **Export boundary** (`lib/export/`): rows of `day, agent, model, client,
  project, branch, tokens, cost`, built from an explicit allowlist. Tests
  assert the exact key set and that no prompt, title, path or session id
  appears in the output. Each session's ccusage cost is split across the days
  it ran using our per-day token counts (cost-weighted), and the parts sum
  back to ccusage's totals exactly.
- `~/.agentsessions/clients.json` names clients and projects by path prefix;
  anything unnamed is a salted hash (per-machine salt in
  `~/.agentsessions/export-salt`). `hashBranches` hashes branch names too.
- Delivery: `/api/export?format=csv|json&since&until`, buttons on Analytics,
  and `agentsessions export` in the CLI.
- **Cost-aware switching:** the resume panel estimates what continuing costs
  on the chosen model (cold and warm cache) against staying on the current
  one. Prices come from ccusage's own table: `lib/usage/pricing.ts` costs a
  synthetic one-token-type-per-session history in a temp HOME and reads the
  per-million rates back.

**Not built:** the collector server that receives exports from several
developers. It is a separate deliverable and needs decisions first: where it
is hosted, who can read it, how long data is kept, and how developers on
client-owned laptops consent.

### Phase 6: Budgets and the status line ✅
- **Budgets** (`lib/budgets/`): a USD limit per calendar day, week (Monday
  start) or month on everything, one agent, one project (path prefix, so
  worktrees count) or one client. Stored in `~/.agentsessions/budgets.json`,
  edited on the Budgets page through `PUT /api/budgets` (same-origin JSON
  only).
- Spend per scope per day: everything and per-agent from ccusage's daily
  report; projects and clients from each session's cost since the history
  start, spread over its days with the export's cost-weighted split.
- **Forecast**: period so far, then the average for each remaining weekday
  over the last four weeks (counted from the first day with spend), or the
  period's own pace with no history. States: on track, forecast over, past
  the warning level, over.
- **Status line**: every evaluation writes `cache/status.json`;
  `agentsessions statusline` (`bin/statusline.js`) prints from it in ~50ms
  and starts a detached `agentsessions budgets --refresh` when it is stale
  (2 minutes while the app runs, which it finds through `cache/server.json`;
  10 minutes otherwise, since that boots a headless server).

### Phase 7: Plan awareness ✅
- **Plan page** (`lib/plan/`, contributed by Atharva Chirde): Claude Code's
  5-hour windows from `ccusage blocks` (the last 30 days, or since the start
  of the month if that is earlier), the current window's burn rate and
  projection, this month at API prices and its month-end pace, and each flat
  plan against paying per token. The chosen plan is stored in
  `~/.agentsessions/plan.json` through `PUT /api/plan`.
- ccusage's burn rate runs from a window's first message to its latest, so a
  few minutes in it projects many times what the window will use. Rates and
  projections wait for 30 minutes of activity; until then the window is
  measured on tokens so far.
- Flat plans are compared with the month-end pace once there is a full day to
  go on, since a plan costs a whole month.
- Write routes share one same-origin check (`lib/http/same-origin.ts`) that
  refuses `Origin: null` and unparseable origins.

## Next

1. **Insights**: ranked findings with a dollar figure: long-thread cost,
   cold-cache resumes, sessions a cheaper model would have handled.
2. **Agent hooks**: warn (or block) a Claude Code prompt that would break a
   hard budget; cold-cache warning on resume; runaway and stuck-loop
   notifications from an optional watcher.
3. **Git outcomes**: AI-assisted commits, cost per merged branch.
4. Collector server for team roll-ups (after the decisions above).
5. Adapters for Gemini CLI, Antigravity and Copilot CLI once real sample data
   is available to test against.
6. Cross-agent hand-off: continue a Codex or OpenCode session in Claude Code
   (and back). Needs a transcript converter per pair.
7. Report the proxy partial-snapshot double count upstream to ccusage.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| ccusage integration | Child process, pinned exact version | Rust binary, and its JSON shape changes between releases |
| Pricing source | `--offline` by default | "Nothing leaves your machine" |
| ccusage telemetry | Disabled per run with an env var | Same, without touching the user's global setting |
| Node baseline | `engines >=22.15`, `.nvmrc` 22, CI 22 | `node:sqlite` and zstd are built in |
| Codex join key | Path under `sessions/`, not `session_meta.id` | That's how ccusage keys Codex rows |
| Prices for estimates | Read back from ccusage via a synthetic history | One price source for the whole app, works offline |
| Unattributed usage | Its own bucket, never dropped | Totals must match ccusage |
| Packaging | `outputFileTracingExcludes` for project files | The tracer otherwise copies fixtures and `.claude/settings.local.json` into the npm bundle |
