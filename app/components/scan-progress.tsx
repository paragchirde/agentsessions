"use client";

import { useEffect, useRef } from "react";
import { AGENTS } from "@/lib/agents/types";
import { useHydrated } from "@/lib/profile-store";
import { AGENT_COLOR } from "./agent-colors";
import { Logo } from "./logo";

// Shown by the loading screens while session logs are read from disk. The
// first read of a large history can take minutes; this says what is being
// read, how far along it is, and keeps moving so it never looks stuck.
//
// It can't be driven by React state: while the server is busy reading logs
// it is too slow to serve the page's script bundles, so nothing would update
// until the read is nearly over. React renders the panel's frame; a small
// inline script fills it in as soon as the loading HTML streams in. After
// client-side navigation (where inline scripts don't run) the effect below
// starts the same code.

type Meta = {
  labels: Record<string, string>;
  colors: Record<string, string>;
  welcomedKey: string;
  tips: string[];
};

const META: Meta = {
  labels: Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, a.label])),
  colors: AGENT_COLOR,
  // Same key the first-run welcome sets once dismissed.
  welcomedKey: "agentsessions:welcomed",
  tips: [
    "Everything stays on this machine: logs are read from disk and served on 127.0.0.1.",
    "Pick any session to copy a command that resumes it in its own CLI.",
    "Analytics splits spend by day, agent, model, project and branch.",
    "Budgets forecast your spend for the rest of each period.",
    "While the app keeps running, later loads re-read only logs that changed.",
  ],
};

// Self-contained on purpose: it is serialized into the inline script, so it
// may use nothing from outside its own body, nor syntax a build could
// rewrite with imported helpers (spread, ??).
function startScanPanel(root: HTMLElement | null, meta: Meta) {
  if (!root || root.dataset.started) return;
  root.dataset.started = "1";
  const panel = root;
  const openedAt = Date.now();
  let firstRun = false;
  try {
    firstRun = !localStorage.getItem(meta.welcomedKey);
  } catch {
    /* storage unavailable */
  }

  type Scan = { agent: string; total: number; done: number; running: boolean; startedAt: number };
  let scans: Scan[] = [];
  let tipShown = -1;

  const field = (name: string) => panel.querySelector(`[data-${name}]`) as HTMLElement;
  const set = (name: string, text: string) => {
    const e = field(name);
    if (e.textContent !== text) e.textContent = text;
  };
  const fmt = (n: number) => n.toLocaleString("en-US");
  const since = (ms: number) => {
    const s = Math.floor(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  };
  const el = (tag: string, cls: string, text?: string) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function render() {
    const elapsed = Date.now() - openedAt;
    // Warm loads finish within this; a panel would only flash.
    if (elapsed < 700) return;

    // Agents with no logs have nothing to show; scans from an earlier page
    // load are finished and not part of this one.
    const current = scans.filter((s) => s.total > 0 && (s.running || s.startedAt >= openedAt - 2000));
    const running = current.some((s) => s.running);
    const total = current.reduce((n, s) => n + s.total, 0);
    const done = current.reduce((n, s) => n + s.done, 0);
    const remaining = total - done;

    if (running) {
      set("title", firstRun ? "Welcome to AgentSessions" : "Reading your session history");
      set(
        "sub",
        firstRun && done < total * 0.9
          ? "First visit: reading your coding agents' history on this machine. Nothing is uploaded."
          : remaining <= Math.max(3, total * 0.03)
            ? `Finishing the largest ${remaining === 1 ? "log" : "logs"}. Big histories take a moment.`
            : `Reading logs from ${current
                .filter((s) => s.running)
                .map((s) => meta.labels[s.agent] || s.agent)
                .join(" and ")}.`,
      );
    } else {
      set("title", total ? "Building your session list" : "Loading your sessions");
      set("sub", total ? "Grouping sessions by project and pricing them. Almost there." : "Checking for new activity.");
    }

    const pct = !total ? null : running ? Math.min(99, Math.floor((done / total) * 100)) : 100;
    set("pct", pct === null ? "" : `${pct}%`);
    set("count", total ? `${fmt(done)} of ${fmt(total)} logs · ${since(elapsed)}` : since(elapsed));
    field("bar").style.width = pct === null ? "100%" : `${Math.max(pct, 2)}%`;

    // One row per agent, only when there is more than one to tell apart.
    const list = field("agents");
    list.textContent = "";
    if (current.length > 1) {
      current.forEach((s) => {
        const label = meta.labels[s.agent] || s.agent;
        const color = meta.colors[s.agent] || "var(--viz-other)";
        const row = el("li", "grid grid-cols-[120px_minmax(0,1fr)_88px] items-center gap-3");
        const name = el("span", "flex min-w-0 items-center gap-2 text-body-strong");
        const dot = el("span", "inline-block h-2 w-2 shrink-0 rounded-full");
        dot.style.background = color;
        name.append(dot, el("span", "truncate", label));
        const track = el("span", "h-1 overflow-hidden rounded-full bg-surface-strong");
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-label", `${label} logs read`);
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", String(s.total));
        track.setAttribute("aria-valuenow", String(s.done));
        const fill = el("span", "block h-full rounded-full transition-[width] duration-500 ease-out");
        fill.style.width = `${Math.round((s.done / s.total) * 100)}%`;
        fill.style.background = color;
        track.append(fill);
        row.append(
          name,
          track,
          el("span", "text-right tabular-nums text-muted", s.running ? `${fmt(s.done)} / ${fmt(s.total)}` : "done"),
        );
        list.append(row);
      });
    }

    // A new tip every few seconds, so a long wait still has something new.
    const tip = Math.floor(elapsed / 6000) % meta.tips.length;
    if (tip !== tipShown) {
      tipShown = tip;
      const t = field("tip");
      t.textContent = meta.tips[tip];
      t.classList.remove("motion-safe:animate-fade-in");
      void t.offsetWidth; // restart the fade
      t.classList.add("motion-safe:animate-fade-in");
    }

    panel.hidden = false;
  }

  function poll() {
    fetch("/api/scan", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { scans: Scan[] } | null) => {
        if (d) scans = d.scans;
      })
      .catch(() => {})
      .finally(() => {
        if (panel.isConnected) setTimeout(poll, 700);
      });
  }

  // The clock and tips keep moving even when a poll is slow to answer.
  const tick = setInterval(() => {
    // The page has loaded and replaced the loading screen.
    if (!panel.isConnected) return clearInterval(tick);
    render();
  }, 250);
  poll();
}

// "<" is escaped so nothing in the data can end the script element.
const INLINE = `(${startScanPanel.toString()})(document.currentScript.previousElementSibling, ${JSON.stringify(
  META,
).replace(/</g, "\\u003c")});`;

// Filled in by the script, not by React: hydration leaves it alone.
const scripted = { suppressHydrationWarning: true, dangerouslySetInnerHTML: { __html: "" } } as const;

export function ScanProgress() {
  const ref = useRef<HTMLElement>(null);
  // True only for a fresh client render (navigation), where the script
  // would never run and React warns about creating one.
  const clientOnly = useHydrated();
  useEffect(() => startScanPanel(ref.current, META), []);
  return (
    <>
      <section
        ref={ref}
        hidden
        suppressHydrationWarning
        role="status"
        aria-live="polite"
        className="relative overflow-hidden rounded-2xl border border-hairline bg-surface px-5 py-5 shadow-pop motion-safe:animate-rise-in sm:px-6"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute -top-28 left-1/2 h-52 w-3/4 -translate-x-1/2 rounded-full bg-accent/10 blur-3xl"
        />
        <div className="relative flex items-center gap-4">
          <div className="relative grid h-12 w-12 shrink-0 place-items-center">
            <svg
              viewBox="0 0 48 48"
              aria-hidden="true"
              className="absolute inset-0 h-12 w-12 [animation-duration:1.4s] motion-safe:animate-spin"
            >
              <circle cx="24" cy="24" r="21" fill="none" stroke="var(--color-hairline)" strokeWidth="2.5" />
              <circle
                cx="24"
                cy="24"
                r="21"
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray="34 132"
              />
            </svg>
            <Logo size={24} />
          </div>
          <div className="min-w-0 flex-1">
            <p data-title className="text-[15px] font-semibold tracking-[-0.01em] text-ink" {...scripted} />
            <p data-sub className="mt-0.5 text-[12.5px] text-muted" {...scripted} />
          </div>
          <div className="shrink-0 text-right">
            <p
              data-pct
              className="text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-ink"
              {...scripted}
            />
            <p data-count className="mt-1.5 text-[11.5px] tabular-nums text-muted" {...scripted} />
          </div>
        </div>

        <div className="relative mt-5 h-2 overflow-hidden rounded-full bg-surface-strong">
          <div
            data-bar
            suppressHydrationWarning
            className="relative h-full overflow-hidden rounded-full bg-accent transition-[width] duration-500 ease-out"
            style={{ width: "2%" }}
          >
            <span className="absolute inset-y-0 left-0 w-1/3 bg-linear-to-r from-transparent via-white/40 to-transparent motion-safe:animate-shimmer" />
          </div>
        </div>

        <ul data-agents className="relative mt-4 space-y-2 text-[12.5px] empty:hidden" {...scripted} />
        <p
          data-tip
          className="relative mt-4 border-t border-hairline-soft pt-3 text-[12px] text-muted"
          {...scripted}
        />
      </section>
      {!clientOnly && <script dangerouslySetInnerHTML={{ __html: INLINE }} />}
    </>
  );
}
