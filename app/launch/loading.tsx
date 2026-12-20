import { ScanProgress } from "../components/scan-progress";
import { Skeleton } from "../components/ui";

export default function Loading() {
  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-20 pt-6 sm:px-6">
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.015em] text-ink">Launch</h1>
      <p className="mt-1 text-[13px] text-muted">Looking for models on this machine…</p>
      <div className="[&>section:not([hidden])]:mt-4">
        <ScanProgress />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_420px]">
        <Skeleton className="h-[520px] rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  );
}
