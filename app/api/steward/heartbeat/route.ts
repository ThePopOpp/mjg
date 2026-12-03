import { NextResponse } from "next/server";
import { deviceFromUA } from "@/lib/analytics/server";
import { getCurrentProfile } from "@/lib/auth/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// "Still here" signal from components/steward/usage-heartbeat.tsx. Records time
// only. The member comes from their own sign-in, never from the request body.
// Always 204: a failure must be invisible to the page.

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const done = () => new NextResponse(null, { status: 204 });
  try {
    const text = await request.text();
    if (text.length > 200) return done();
    const area = (JSON.parse(text) as { area?: unknown })?.area;
    if (area !== "chat" && area !== "blueprint" && area !== "more") return done();
    const profile = await getCurrentProfile();
    if (!profile) return done();
    const { error } = await createSupabaseAdminClient().rpc("steward_heartbeat", {
      p_profile: profile.id,
      p_area: area,
      p_device: deviceFromUA(request.headers.get("user-agent") ?? ""),
    });
    if (error) console.error("[steward] heartbeat failed", error.message);
  } catch {
    // Malformed body or no session; nothing to record.
  }
  return done();
}
