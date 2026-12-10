import { NextResponse } from "next/server";
import { cronSecretMatches, presentedSecret } from "@/lib/auth/cron-secret";
import { processDueCampaigns } from "@/lib/email/campaigns/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Starts due campaigns and sends the next batch of queued recipients. Called
 * every 2 minutes by a Coolify scheduled task (`node scripts/campaigns-cron.mjs`)
 * with EXPERIENCE_CRON_SECRET. Safe to overlap: rows are claimed atomically.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  if (!cronSecretMatches(presentedSecret(request, body))) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  try {
    const report = await processDueCampaigns();
    return NextResponse.json({ ok: true, ...report });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed." }, { status: 500 });
  }
}
