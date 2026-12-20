import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getBudgetView } from "@/lib/budgets/report";
import { saveBudgets } from "@/lib/budgets/store";
import { parseBudgets } from "@/lib/budgets/types";
import { isSameOrigin } from "@/lib/http/same-origin";

// Always read fresh from disk — spend changes as the user works.
export const dynamic = "force-dynamic";

// GET /api/budgets — every budget with its current status. Also refreshes
// the snapshot the status line reads (`agentsessions statusline`).
export async function GET() {
  try {
    const { budgets, report } = await getBudgetView();
    return NextResponse.json({ budgets, report });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to evaluate budgets" },
      { status: 500 },
    );
  }
}

// PUT /api/budgets {budgets: [...]} — replaces the saved list. Only this
// app's own pages may write.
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
  const budgets = parseBudgets(body, randomUUID);
  try {
    await saveBudgets(budgets);
    return NextResponse.json({ budgets });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save budgets" },
      { status: 500 },
    );
  }
}
