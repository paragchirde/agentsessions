// Regenerates the README screenshots in docs/screenshots from a server
// running on synthetic data, driving headless Chrome over the DevTools
// protocol (no Puppeteer needed):
//
//   node scripts/demo-home.mjs
//   HOME="$PWD/.demo/home" node bin/cli.js --port 4318 --no-open &
//   node scripts/screenshots.mjs [http://127.0.0.1:4318]
//
// Set CHROME to the browser binary if it isn't in the usual place.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:4318";
const OUT = path.join(process.cwd(), "docs", "screenshots");
const PORT = 9333;

const CANDIDATES = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chromePath = CANDIDATES.find((p) => existsSync(p));
if (!chromePath) throw new Error("Chrome not found; set CHROME=/path/to/chrome");

// Each shot: a page and a region — from the top of the page or a panel's
// heading down to the end of a panel (or the end of the row it sits in), a
// fixed height, the whole page, or one element. `setup` runs in the page
// first to put it in the state worth showing. Clips are in CSS pixels,
// rendered at 2x. Shots with two themes get a dark twin.
const SHOTS = [
  { file: "analytics", url: "/analytics?period=90d", to: "Spend over time", themes: ["light", "dark"] },
  { file: "sessions", url: "/", height: 900, themes: ["light", "dark"] },
  {
    // The details pane continuing a Claude Code session on another model.
    file: "resume",
    url: "/",
    setup: `pick(document.querySelector('[aria-label="Session details"] select'), /deepseek/i)`,
    element: '[aria-label="Session details"]',
    height: 505,
  },
  { file: "analytics-detail", url: "/analytics?period=90d", from: "Activity", to: "Spend by model" },
  { file: "analytics-tokens", url: "/analytics?period=90d", from: "Tokens vs spend by type", to: "Cost per session" },
  { file: "budgets", url: "/budgets", height: 1080, themes: ["light", "dark"] },
  { file: "plan", url: "/plan", height: "page", themes: ["light", "dark"] },
  {
    file: "launch",
    url: "/launch",
    setup: `document.querySelector('[role="radio"][aria-label*="Qwen"]').click();
      type(document.querySelector("textarea"), "Add retries with backoff to the deploy script")`,
    height: "page",
  },
];

// Helpers for `setup`: React only sees value changes made through the
// native setter followed by an input or change event.
const SETUP_HELPERS = `
  const setValue = (el, v, event) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, v);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  };
  const type = (el, text) => setValue(el, text, "input");
  const pick = (select, re) => setValue(select, [...select.options].find((o) => re.test(o.text)).value, "change");
`;

const chromeDir = mkdtempSync(path.join(os.tmpdir(), "agentsessions-shots-"));
const chrome = spawn(chromePath, [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--no-first-run",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${chromeDir}`,
  "about:blank",
]);

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Chrome's DevTools endpoint never came up");
}

const ws = new WebSocket(await target());
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let nextId = 0;
const pending = new Map();
const waiters = [];
ws.addEventListener("message", (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  } else if (msg.method) {
    for (const w of waiters.splice(0)) {
      if (w.method === msg.method) w.resolve();
      else waiters.push(w);
    }
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

await send("Page.enable");
// The first-run welcome would cover every shot of the Sessions page.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `try { localStorage.setItem("agentsessions:welcomed", "true") } catch {}`,
});
mkdirSync(OUT, { recursive: true });

try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false });
  for (const shot of SHOTS) {
    for (const theme of shot.themes ?? ["light"]) {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      const loaded = once("Page.loadEventFired");
      await send("Page.navigate", { url: BASE + shot.url });
      await loaded;
      await new Promise((r) => setTimeout(r, 2500)); // hydration, fonts and streamed costs
      if (shot.setup) {
        await evaluate(`(() => { ${SETUP_HELPERS} ${shot.setup} })()`);
        await new Promise((r) => setTimeout(r, 400));
      }
      const box = await evaluate(`(() => {
        const section = (text) => [...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === text)?.closest("section");
        // A panel in a two-column row ends where its row ends.
        const bottomOf = (el) => (el.parentElement.classList.contains("grid") ? el.parentElement : el).getBoundingClientRect().bottom;
        const pad = 12; // inside the 16px gap between panels
        const from = ${JSON.stringify(shot.from ?? null)};
        const to = ${JSON.stringify(shot.to ?? null)};
        const height = ${JSON.stringify(shot.height ?? 1000)};
        const element = ${JSON.stringify(shot.element ?? null)};
        if (element) {
          const r = document.querySelector(element).getBoundingClientRect();
          return { x: r.left, width: r.width, y: r.top + scrollY, height: Math.min(height, r.height) };
        }
        const top = from ? section(from).getBoundingClientRect().top + scrollY - pad : 0;
        const bottom = to
          ? bottomOf(section(to)) + scrollY + pad
          : height === "page"
            ? document.documentElement.scrollHeight
            : top + height;
        return { x: 0, width: innerWidth, y: top, height: bottom - top };
      })()`);
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: { ...box, scale: 1 },
      });
      const file = path.join(OUT, `${shot.file}-${theme}.png`);
      writeFileSync(file, Buffer.from(data, "base64"));
      console.log(`✓ ${path.relative(process.cwd(), file)}`);
    }
  }
} finally {
  ws.close();
  const exited = new Promise((r) => chrome.once("exit", r));
  chrome.kill();
  await exited;
  rmSync(chromeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
