import { NextResponse, type NextRequest } from "next/server";
import { savePlan } from "@/lib/plan/store";
import { parsePlanSettings } from "@/lib/plan/types";

// Only this app's own pages may write. An Origin of "null" (sandboxed
// frames, some redirects) or one that can't be parsed is refused, not
// trusted.
function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

// PUT /api/plan {plan, customMonthly} — saves which plan the user pays for.
export async function PUT(request: NextRequest) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin writes are not allowed" }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body is not valid JSON" }, { status: 400 });
  }
  const settings = parsePlanSettings(body);
  if (settings.plan === "custom" && settings.customMonthly === null) {
    return NextResponse.json({ error: "Enter the monthly price of your plan" }, { status: 400 });
  }
  try {
    await savePlan(settings);
    return NextResponse.json({ settings });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to save plan" }, { status: 500 });
  }
}
