import { ScanProgress } from "../components/scan-progress";
import { Skeleton } from "../components/ui";

// Shown while ccusage reports Claude Code's 5-hour windows.
export default function Loading() {
  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.015em] text-ink">Plan</h1>
      <p className="mt-1 text-[13px] text-muted">Reading usage windows with ccusage…</p>
      <div className="[&>section:not([hidden])]:mt-4">
        <ScanProgress />
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 2 }, (_, i) => (
          <div key={i} className="space-y-3 rounded-xl border border-hairline bg-surface p-5">
            <Skeleton className="h-4 w-40" />
            <div className="grid grid-cols-3 gap-4">
              {Array.from({ length: 3 }, (_, j) => (
                <Skeleton key={j} className="h-12" />
              ))}
            </div>
            <Skeleton className="h-2" />
          </div>
        ))}
      </div>
      <div className="mt-4 space-y-3 rounded-xl border border-hairline bg-surface p-5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-14" />
      </div>
    </div>
  );
}
