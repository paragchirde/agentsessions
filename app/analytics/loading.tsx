import { ScanProgress } from "../components/scan-progress";
import { Skeleton } from "../components/ui";

// Shown while ccusage reports on the period (a few seconds on first load).
export default function Loading() {
  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.015em] text-ink">Analytics</h1>
      <p className="mt-1 text-[13px] text-muted">Reading usage with ccusage…</p>
      <div className="[&>section:not([hidden])]:mt-4">
        <ScanProgress />
      </div>
      <div className="mt-4 space-y-4 border-t border-hairline pt-5">
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-hairline bg-hairline sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="space-y-3 bg-surface p-5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-7 w-28" />
              <Skeleton className="h-10" />
            </div>
          ))}
        </div>
        <div className="rounded-xl border border-hairline bg-surface p-5">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-6 h-60" />
        </div>
      </div>
    </div>
  );
}
