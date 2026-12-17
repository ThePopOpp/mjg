import { NextResponse } from "next/server";
import { cronSecretMatches, presentedSecret } from "@/lib/auth/cron-secret";
import { runDue } from "@/lib/automations/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Automation Canvas tick: enrols people from each active automation's trigger and
 * resumes runs whose wait is over. Called every 5 minutes by the Coolify task
 * `automations-run-due` (`node scripts/automations-cron.mjs`) with EXPERIENCE_CRON_SECRET.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  if (!cronSecretMatches(presentedSecret(request, body))) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  try {
    return NextResponse.json({ ok: true, ...(await runDue()) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed." }, { status: 500 });
  }
}
