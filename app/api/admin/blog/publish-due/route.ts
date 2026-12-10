import { NextResponse } from "next/server";
import { cronSecretMatches, presentedSecret } from "@/lib/auth/cron-secret";
import { publishDuePosts } from "@/lib/content/blog-publishing";

export const dynamic = "force-dynamic";

/**
 * Marks due scheduled articles as published and records when. Called every few
 * minutes by a Coolify scheduled task (`node scripts/blog-cron.mjs`) with
 * EXPERIENCE_CRON_SECRET. Posts are already visible at their publish time
 * (livePostFilter); this keeps their status and go-live record accurate.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  if (!cronSecretMatches(presentedSecret(request, body))) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  try {
    const published = await publishDuePosts();
    return NextResponse.json({ ok: true, published });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed." }, { status: 500 });
  }
}
