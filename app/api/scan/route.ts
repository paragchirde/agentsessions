import { NextResponse } from "next/server";
import { scanProgress } from "@/lib/agents/progress";

// Polled by the loading screens while sessions are first read from disk.
// Reports file counts only, never paths or content.
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ scans: scanProgress() });
}
