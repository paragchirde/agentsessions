"use client";

// Pagination for every list and table that can grow with history: a hook
// that tracks the page, a compact pager, and two ready-made wrappers for
// rows a server component has already rendered.

import { useState, type ReactNode } from "react";
import { formatNumber } from "@/lib/format";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";
import { cx } from "./ui";

export type Pagination = {
  page: number; // 0-based, always within range
  pageCount: number;
  pageSize: number;
  total: number;
  start: number; // first index on the page
  end: number; // one past the last index on the page
  setPage: (page: number) => void;
  slice: <T>(items: T[]) => T[];
};

// `resetKey` names what the list shows (filters, sort, period). When it
// changes the list goes back to page 1, without an effect or a stale frame.
export function usePagination(total: number, pageSize: number, resetKey = "", initialPage = 0): Pagination {
  const [state, setState] = useState({ key: resetKey, page: initialPage });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const wanted = state.key === resetKey ? state.page : 0;
  const page = Math.min(Math.max(wanted, 0), pageCount - 1);
  const start = page * pageSize;
  const end = Math.min(start + pageSize, total);
  return {
    page,
    pageCount,
    pageSize,
    total,
    start,
    end,
    setPage: (p) => setState({ key: resetKey, page: p }),
    slice: (items) => items.slice(start, end),
  };
}

const navButton =
  "inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted transition-colors enabled:hover:bg-surface-soft enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-40";

// Page numbers to show: the first, the last, and the pages around the current
// one, with null where a run is skipped.
function pageList(page: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const keep = new Set([0, count - 1, page - 1, page, page + 1]);
  if (page <= 2) [1, 2, 3].forEach((p) => keep.add(p));
  if (page >= count - 3) [count - 4, count - 3, count - 2].forEach((p) => keep.add(p));
  const pages = [...keep].filter((p) => p >= 0 && p < count).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  pages.forEach((p, i) => {
    if (i > 0 && p - pages[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
}

export function Pager({
  pagination: p,
  noun = "items",
  onPageChange,
  className = "",
}: {
  pagination: Pagination;
  noun?: string;
  onPageChange?: (page: number) => void;
  className?: string;
}) {
  if (p.pageCount <= 1) return null;
  const go = (page: number) => {
    p.setPage(page);
    onPageChange?.(page);
  };
  return (
    <nav aria-label={`${noun} pages`} className={cx("flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted", className)}>
      <span className="tabular-nums">
        {formatNumber(p.start + 1)}–{formatNumber(p.end)} of {formatNumber(p.total)} {noun}
      </span>
      <span className="flex items-center gap-0.5">
        <button type="button" className={navButton} disabled={p.page === 0} onClick={() => go(p.page - 1)} aria-label="Previous page">
          <ChevronLeftIcon size={13} />
          <span className="hidden sm:inline">Prev</span>
        </button>
        {pageList(p.page, p.pageCount).map((n, i) =>
          n === null ? (
            <span key={`gap${i}`} className="px-1 text-muted-soft">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              onClick={() => go(n)}
              aria-current={n === p.page ? "page" : undefined}
              aria-label={`Page ${n + 1}`}
              className={cx(
                "h-7 min-w-7 rounded-md px-1.5 text-[12px] font-medium tabular-nums transition-colors",
                n === p.page
                  ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_1px_var(--color-hairline)]"
                  : "text-muted hover:bg-surface-soft hover:text-ink",
              )}
            >
              {n + 1}
            </button>
          ),
        )}
        <button
          type="button"
          className={navButton}
          disabled={p.page >= p.pageCount - 1}
          onClick={() => go(p.page + 1)}
          aria-label="Next page"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRightIcon size={13} />
        </button>
      </span>
    </nav>
  );
}

// A list whose rows were rendered by a server component.
export function PagedList({
  items,
  pageSize,
  noun,
  className,
  pagerClassName = "mt-3",
}: {
  items: ReactNode[];
  pageSize: number;
  noun?: string;
  className?: string;
  pagerClassName?: string;
}) {
  const p = usePagination(items.length, pageSize);
  return (
    <>
      <ul className={className}>{p.slice(items)}</ul>
      <Pager pagination={p} noun={noun} className={pagerClassName} />
    </>
  );
}

// A table whose header and rows were rendered by a server component.
export function PagedTable({
  head,
  rows,
  pageSize,
  noun,
  className,
  headClassName,
  bodyClassName,
  wrapperClassName,
  pagerClassName = "mt-3",
}: {
  head: ReactNode;
  rows: ReactNode[];
  pageSize: number;
  noun?: string;
  className?: string;
  headClassName?: string;
  bodyClassName?: string;
  wrapperClassName?: string;
  pagerClassName?: string;
}) {
  const p = usePagination(rows.length, pageSize);
  return (
    <>
      <div className={wrapperClassName}>
        <table className={className}>
          <thead className={headClassName}>{head}</thead>
          <tbody className={bodyClassName}>{p.slice(rows)}</tbody>
        </table>
      </div>
      <Pager pagination={p} noun={noun} className={pagerClassName} />
    </>
  );
}
