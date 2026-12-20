import { ScanProgress } from "./components/scan-progress";
import { Skeleton } from "./components/ui";

// Shown while the session list is read from disk.
export default function Loading() {
  return (
    <div className="mx-auto grid max-w-[1440px] lg:grid-cols-[244px_minmax(0,1fr)] xl:grid-cols-[244px_minmax(0,1fr)_440px]">
      <div className="hidden space-y-2 border-r border-hairline px-5 py-6 lg:block">
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="h-5" />
        ))}
      </div>
      <div className="space-y-3 px-4 py-5 sm:px-6">
        <ScanProgress />
        <Skeleton className="h-9" />
        <div className="divide-y divide-hairline-soft rounded-xl border border-hairline bg-surface">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="space-y-2 px-4 py-3.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          ))}
        </div>
      </div>
      <div className="hidden border-l border-hairline bg-surface xl:block" />
    </div>
  );
}
