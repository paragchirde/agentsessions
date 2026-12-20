import { NextResponse, type NextRequest } from "next/server";
import { isLoopbackHost } from "@/lib/http/local";
import { searchMessages } from "@/lib/search/messages";

// Transcripts change as the user works; the adapters' per-file caches keep
// repeat searches fast.
export const dynamic = "force-dynamic";

const MAX_QUERY = 200;

// GET /api/search?q=… — sessions whose prompts or replies contain every term.
export async function GET(request: NextRequest) {
  if (!isLoopbackHost(request.headers.get("host"))) {
    return NextResponse.json({ error: "Message search is only served on 127.0.0.1" }, { status: 403 });
  }
  const q = request.nextUrl.searchParams.get("q") ?? "";
  if (q.length > MAX_QUERY) {
    return NextResponse.json({ error: `Query is longer than ${MAX_QUERY} characters` }, { status: 400 });
  }
  try {
    return NextResponse.json(await searchMessages(q));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed" },
      { status: 500 },
    );
  }
}
