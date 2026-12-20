"use client";

// Which plan the user pays for. Saved to ~/.agentsessions/plan.json; the
// page re-renders its comparison from it.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PLANS, type PlanId, type PlanSettings } from "@/lib/plan/types";
import { buttonClass, cx, fieldClass } from "../components/ui";
import { toast } from "../components/ui-client";

export function PlanPicker({ settings }: { settings: PlanSettings }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [plan, setPlan] = useState<PlanId>(settings.plan);
  const [custom, setCustom] = useState(settings.customMonthly === null ? "" : String(settings.customMonthly));
  const [saving, setSaving] = useState(false);

  const customValue = Number(custom);
  const customValid = custom.trim() !== "" && Number.isFinite(customValue) && customValue > 0;
  const dirty = plan !== settings.plan || (plan === "custom" && customValue !== settings.customMonthly);
  const canSave = dirty && (plan !== "custom" || customValid) && !saving && !pending;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/plan", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, customMonthly: plan === "custom" ? customValue : null }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? res.statusText);
      toast("Plan saved");
      startTransition(() => router.refresh());
    } catch (err) {
      toast(`Couldn't save: ${err instanceof Error ? err.message : "unknown error"}`, false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Your Claude plan" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
        {PLANS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={plan === p.id}
            aria-label={`${p.label}: ${p.note}`}
            onClick={() => setPlan(p.id)}
            className={cx(
              "rounded-lg border px-3 py-2.5 text-left transition-colors",
              plan === p.id ? "border-ink/40 bg-surface-strong" : "border-hairline bg-surface hover:bg-surface-soft",
            )}
          >
            <span className="block text-[13px] font-medium text-ink">{p.label}</span>
            <span className="block text-[12px] text-muted">{p.note}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {plan === "custom" && (
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-body-strong">Monthly price (USD)</span>
            <input
              inputMode="decimal"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="e.g. 150"
              className={cx(fieldClass, "h-8 w-40")}
            />
          </label>
        )}
        <button type="button" disabled={!canSave} onClick={save} className={buttonClass("primary")}>
          {saving || pending ? "Saving…" : "Save plan"}
        </button>
      </div>
    </div>
  );
}
