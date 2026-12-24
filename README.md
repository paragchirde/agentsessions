<div align="center">

# AgentSessions

**Every coding-agent session on your machine: searchable, resumable and costed.**

Claude Code · Codex · OpenCode · OpenClaw, with token and cost accounting from [ccusage](https://github.com/ccusage/ccusage).<br>
One command, runs entirely on your machine.

[![CI](https://github.com/paragchirde/agentsessions/actions/workflows/ci.yml/badge.svg)](https://github.com/paragchirde/agentsessions/actions/workflows/ci.yml)
![Node ≥ 22.15](https://img.shields.io/badge/node-%E2%89%A5%2022.15-3c873a)
![Local only](https://img.shields.io/badge/data-stays%20local-cc785c)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```bash
npx @paragtech31/agentsessions
```

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/analytics-dark.png">
  <img alt="The Analytics page: spend, sessions, tokens and cache hit rate for the last 90 days with the change from the previous 90, and weekly spend stacked by agent with an average line" src="docs/screenshots/analytics-light.png">
</picture>

<p align="center"><sub>All screenshots use synthetic demo data (<code>scripts/demo-home.mjs</code>).</sub></p>

## Why

Every coding agent saves its sessions somewhere different. Once the terminal is closed, it's hard to answer simple questions:

- *Which project was that conversation in, and how do I get back into it?*
- *What did last month cost, and which model, agent, project or branch spent it?*
- *Can I continue this session on a cheaper model, and what would switching cost?*

AgentSessions reads every agent's history from disk and gives you one view across projects and agents.

## Sessions

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/sessions-dark.png">
  <img alt="The Sessions page: project and agent filters on the left, sessions grouped by when they ran with each one's cost, and the selected session's details with its resume command and the cost of continuing on another model" src="docs/screenshots/sessions-light.png">
</picture>

- **Every session from every supported agent in one list**, newest first and grouped by when it ran. Filter by project or agent, search titles, prompts and branches, or sort by cost. A project worked on with several agents is one project.
- **What each session cost**, from ccusage, and the total for whatever is filtered: one project, one agent, one search.
- **Resume in one paste.** The details pane has the right command for the session's agent: `claude --resume`, `codex resume` or `opencode --session`, with a fork option where the agent supports one. Hover a row to copy it straight from the list.
- **Continue a Claude Code session on any model**: Anthropic, a local Ollama model, or a LiteLLM/OpenRouter backend. A context-fit check warns before the thread is too big for the new model, and the pane shows what the first turn and each later turn will cost there.
- **Keyboard first:** <kbd>/</kbd> searches, <kbd>↑</kbd> <kbd>↓</kbd> move through the list, <kbd>C</kbd> copies the resume command. Filters and the selected session live in the URL, so a view can be bookmarked.

<img align="right" width="380" alt="The details pane for a Claude Code session: cost, tokens, messages, context, tool calls and duration, then a resume command that continues it on DeepSeek V4 Pro through Ollama, marked as a tight fit for the context window, with the estimated cost of the first and later turns" src="docs/screenshots/resume-light.png">

### Continue on another model

Pick any model in the details pane and the resume command changes to match: `claude --resume` for Anthropic models, `ollama launch claude` for local and Ollama Cloud models, or an env-prefixed command for a LiteLLM/OpenRouter profile you add.

Before you paste it, you can see:

- whether the session's context fits the new model's window (*fits context*, *tight fit* or *exceeds window*),
- what the first turn costs there, since switching re-sends the whole thread uncached,
- what each later turn costs, next to staying on the current model.

<br clear="right">

## Launch

<img alt="The Launch page: three steps (project, model and options) with the detected models as cards, Qwen2.5 Coder running locally selected, and the generated ollama launch command with a Copy button" src="docs/screenshots/launch-light.png">

Start a new Claude Code session on any backend this machine can reach: pick a project, a model (Anthropic, models Ollama has pulled, Ollama Cloud, or a profile you add) and a permission mode, optionally type the first prompt, and copy the command. Each model card shows its provider, context window and whether it can run as an agent (tool use) or only chat. Recent launches are kept for one-click reuse.

## Analytics

One period control (7 days, 30 days, 90 days, 12 months or all time) scopes every number on the page, so the breakdowns always add up to the headline. Each chart answers one question:

| Question | Chart |
|---|---|
| How much did I spend, and is it going up? | The period's spend, its change from the previous period, and a sparkline |
| When, and on which agent? | Stacked columns by day, week or month, with an average line |
| What does my week look like? | A calendar heatmap shaded by quartile, the average day for each weekday, active days and longest streak |
| Why don't token volume and spend line up? | Token types as a share of volume next to their share of the bill |
| Is spend driven by a few big sessions? | Two histograms on one log axis: sessions per cost band, and each band's share of spend |
| Which model, project, branch or tool? | Ranked bars, and a branch table with inline bars |

<img alt="Activity heatmap for 90 days with streak stats and the average day by weekday, then spend by agent and by model" src="docs/screenshots/analytics-detail-light.png">

<img alt="Token types compared by share of volume and share of spend, next to cost per session: median, 90th percentile and largest, with session counts and share of spend for each cost band" src="docs/screenshots/analytics-tokens-light.png">

Models that ccusage has no price for are listed, counted in tokens, and left out of cost totals rather than counted as free. Colors keep one meaning per agent and are checked for color-blind separation and contrast in light and dark mode. Every chart has hover and keyboard tooltips, and its values are also in a data table or printed labels.

## Budgets

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/budgets-dark.png">
  <img alt="The Budgets page: a monthly budget for all agents forecast to go $8.97 over around Dec 30, a daily Claude Code budget past its 70% warning with the last two weeks of daily spend against the limit, and weekly and monthly project budgets on track" src="docs/screenshots/budgets-light.png">
</picture>

Set a dollar limit per day, week or month on everything, one agent, one project or one client (clients come from `clients.json`, see [Privacy](#privacy)). Each budget shows:

- **What's spent this period**, and how much is left per day for the days remaining.
- **A forecast for the period's end**: the period so far plus your average for each remaining weekday over the last four weeks. If it's heading over, you see by how much and roughly the day it would run out.
- **A burn-up chart** of spend against the limit. Daily budgets show the last two weeks instead, so you can see how often that limit would have been crossed.
- **A status**: on track, forecast over, past the warning level (80% unless you change it), or over.

The editor shows each scope's typical spend for the period you pick and suggests a round limit from it. Budgets are saved in `~/.agentsessions/budgets.json`.

### In your status line

Budgets also show under the prompt in Claude Code:

```text
session $0.42 · today $4.10 · storefront 28% of $50/mo · All agents 50% of $90/mo → $99
```

The line shows the session's cost, today's spend, the budget for the project you're in, and whichever other budget is closest to its limit. A budget turns amber at its warning level or when its forecast (`→`) is over, and red once it's over. To set it up:

```bash
npm i -g @paragtech31/agentsessions
```

```jsonc
// ~/.claude/settings.json
"statusLine": { "type": "command", "command": "agentsessions statusline" }
```

The status line prints from a snapshot in about 50ms, so it never slows the agent down. The snapshot is refreshed in the background: every two minutes while the app is running, every ten minutes otherwise. `agentsessions budgets` prints every budget in a terminal.

## Plan

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/plan-dark.png">
  <img alt="The Plan page: no 5-hour window open, December's Claude Code usage of $86.55 at API prices heading for $137.82, which a $100 Max 5x plan covers 1.4 times over, the plan picker, each flat plan compared with paying per token, and the last week's windows" src="docs/screenshots/plan-light.png">
</picture>

Claude plans limit usage in 5-hour windows and charge a flat monthly price. The Plan page shows whether that price is worth it:

- **The current window**: spend and tokens so far, and once it has 30 minutes of activity, the burn rate and where it ends at that pace. Plan limits aren't published in tokens, so the window is measured against your busiest one in the last 30 days.
- **This month**: Claude Code usage at API prices, the month-end pace, and what your plan covers at that pace (or that paying per token would be cheaper).
- **Plans compared**: Pro, Max 5x, Max 20x or your own price against paying per token for the same usage.
- **The last 7 days**: every window, sized against the busiest.

Pick your plan on the page; it's saved in `~/.agentsessions/plan.json`. Windows come from `ccusage blocks`, which covers Claude Code only. Plan prices are US monthly list prices; use a custom price for annual billing, other currencies or team seats.

## Export

Token and cost totals per day, agent, model, project and branch, as CSV or JSON, for client billing or a team roll-up. Download them from the **Export** menu on the Analytics page (it covers the selected period), or from a terminal:

```bash
agentsessions export --format csv --since 2026-12-01 --out usage.csv
```

## Run it

```bash
npx @paragtech31/agentsessions
```

It starts a local server on `127.0.0.1` and opens your browser. Requires **Node ≥ 22.15** (older versions run, but skip OpenCode sessions and compressed Codex logs). Ollama is optional; if it's running, its models are detected automatically.

```bash
agentsessions --port 4317        # choose a port (default 4317)
agentsessions --no-open          # don't open the browser
agentsessions --online-pricing   # fetch current prices instead of ccusage's built-in table
agentsessions budgets            # every budget's spend and forecast, in the terminal
agentsessions statusline         # for Claude Code's statusLine setting (see Budgets)
```

### Supported agents

| Agent | Sessions | Resume | Cost |
|---|---|---|---|
| Claude Code | ✓ (incl. subagents) | ✓ on any model, fork | ✓ |
| Codex | ✓ (incl. archived, `.jsonl.zst`) | `codex resume` | ✓ |
| OpenCode | ✓ | `opencode --session`, fork | ✓ |
| OpenClaw | ✓ | — (chat-channel sessions) | ✓ |
| Gemini CLI, Antigravity, Copilot CLI, Amp, Goose, Qwen and others ccusage reads | — | — | ✓ |
| Cursor, Warp | — | — | — (history isn't stored locally) |

The Analytics page lists which of these it found on your machine. Notes on each agent's storage format are in [docs/agents.md](docs/agents.md).

## Privacy

- Session logs are read from disk and never leave your machine. The server binds to `127.0.0.1`.
- ccusage runs with its telemetry **disabled** and with `--offline` pricing (its built-in LiteLLM price table) unless you pass `--online-pricing`.
- Budgets and the status-line snapshot are files in `~/.agentsessions/`. The app only accepts budget changes from its own pages.
- Launch and resume generate commands for you to copy. AgentSessions never runs them and never handles your credentials. Custom model profiles stay in your browser.
- The export contains only these fields: `day, agent, model, client, project, branch, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cost`. No prompts, code, titles or file paths. Projects appear as a salted hash unless you name them:

```jsonc
// ~/.agentsessions/clients.json
{
  "hashBranches": false,          // true to hash branch names as well
  "clients": [
    {
      "name": "Acme",
      "projects": [
        { "name": "acme-web", "path": "/Users/me/work/acme-web" },
        { "name": "acme-api", "paths": ["/Users/me/work/acme-api", "/Users/me/.codex/worktrees"] }
      ]
    }
  ]
}
```

## How it works

Two data planes, joined on the session id:

- **Metadata** (titles, prompts, project, branch, tools, context size) comes from AgentSessions' own readers in `lib/agents/`, one adapter per agent.
- **Accounting** (tokens, cost) comes from the pinned `ccusage` binary, run as a child process (`lib/usage/`). For a period, ccusage's `--since` cuts each session to the window, so a session that started earlier counts only its usage inside it. If ccusage is missing or fails, the app falls back to its own token counts (same de-duplication rules, no prices) and says why.

## Develop

```bash
nvm use                  # Node 22 (see .nvmrc)
npm install
npm run dev              # http://127.0.0.1:3000 (local only)
npm test                 # vitest
npm run fixtures:oracle  # rebuild binary fixtures + re-run ccusage over fixtures/home
npm run package          # production build + standalone bundle (what gets published)
```

Tests run against synthetic logs in `fixtures/home`. ccusage's output over the same fixtures (`fixtures/ccusage/`) is the ground truth the parsers are checked against. See [docs/ROADMAP.md](docs/ROADMAP.md) for the architecture and plan.

To try the app with realistic data, or to regenerate the screenshots above:

```bash
node scripts/demo-home.mjs                                      # ~6 months of history in .demo/home
npm run package
HOME="$PWD/.demo/home" node bin/cli.js --port 4318 --no-open &  # the app, reading only the demo data
node scripts/screenshots.mjs                                    # headless Chrome → docs/screenshots
```

## License

MIT © Parag Chirde
