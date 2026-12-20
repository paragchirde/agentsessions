"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LockIcon } from "./icons";
import { Logo } from "./logo";
import { ThemeToggle } from "./theme-toggle";
import { cx } from "./ui";

// Also listed in the first-run welcome.
export const TABS = [
  { label: "Sessions", href: "/" },
  { label: "Analytics", href: "/analytics" },
  { label: "Budgets", href: "/budgets" },
  { label: "Plan", href: "/plan" },
  { label: "Launch", href: "/launch" },
] as const;

export function SiteNav() {
  const pathname = usePathname();
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <header className="sticky top-0 z-40 border-b border-hairline bg-canvas/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 sm:gap-8 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2 rounded-md" aria-label="AgentSessions home">
          <Logo size={22} />
          <span className="hidden text-[15px] font-semibold tracking-[-0.01em] text-ink sm:inline">AgentSessions</span>
        </Link>

        {/* On a phone the tabs scroll sideways inside the header, not the page. */}
        <nav
          aria-label="Main"
          className="flex h-full min-w-0 items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none] sm:gap-1"
        >
          {TABS.map((t) => {
            const active = isActive(t.href);
            return (
              <Link
                key={t.href}
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "relative flex shrink-0 items-center px-2 text-[13.5px] font-medium transition-colors sm:px-2.5",
                  active
                    ? "text-ink after:absolute after:inset-x-2 after:bottom-0 sm:after:inset-x-2.5 after:h-0.5 after:rounded-full after:bg-ink"
                    : "text-muted hover:text-ink",
                )}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span
            className="hidden items-center gap-1.5 rounded-full border border-hairline bg-surface px-2.5 py-1 text-[12px] font-medium text-muted md:flex"
            title="AgentSessions reads session logs from disk and serves them on 127.0.0.1. Nothing leaves this machine."
          >
            <LockIcon size={12} />
            Local only
          </span>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
