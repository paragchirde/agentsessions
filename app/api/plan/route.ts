import { NextResponse, type NextRequest } from "next/server";
import { savePlan } from "@/lib/plan/store";
import { parsePlanSettings } from "@/lib/plan/types";
import { isSameOrigin } from "@/lib/http/same-origin";

// PUT /api/plan {plan, customMonthly} — saves which plan the user pays for.
// Only this app's own pages may write.
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request.headers)) {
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
