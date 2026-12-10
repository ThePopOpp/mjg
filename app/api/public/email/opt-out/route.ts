import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { unsubscribeFromRetreat } from "@/lib/annual-retreat/server";
import { recordMarketingOptOut } from "@/lib/email/suppression";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = String(body.email ?? "").trim().toLowerCase();

    if (!email || !email.includes("@")) {
      return NextResponse.json({ error: "Valid email address is required." }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const now = new Date().toISOString();
    const ip = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? null;
    const ua = request.headers.get("user-agent") ?? null;

    // Includes archived participants on purpose: an opt-out must always be recorded.
    const { data: participant } = await supabase
      .from("participants")
      .select("id")
      .ilike("email", email)
      .maybeSingle();

    if (participant) {
      await supabase
        .from("participants")
        .update({
          email_opt_in: false,
          email_opt_out_at: now,
          email_journey_opt_in: false,
          future_updates_opt_in: false,
        })
        .eq("id", participant.id);

      await supabase.from("consent_events").insert({
        entity_type: "participant",
        entity_id: participant.id,
        channel: "email",
        event_type: "opt_out",
        source: "web_form",
        ip_address: ip,
        user_agent: ua,
      });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("id")
      .ilike("email", email)
      .maybeSingle();

    if (profile) {
      await supabase
        .from("profiles")
        .update({ email_opt_in: false, email_opt_out_at: now })
        .eq("id", profile.id);

      await supabase.from("consent_events").insert({
        entity_type: "profile",
        entity_id: profile.id,
        channel: "email",
        event_type: "opt_out",
        source: "web_form",
        ip_address: ip,
        user_agent: ua,
      });
    }

    // Contacts and leads (incl. prospecting leads emailed through lead_outreach_email).
    await supabase.from("contacts").update({ email_opt_in: false }).ilike("email", email).eq("email_opt_in", true);
    // The suppression list every newsletter/campaign send checks, and the newsletter status.
    await recordMarketingOptOut(email, { source: "email_preferences", ip, userAgent: ua });

    // The Facilitator Welcome Series also keeps its own record, so an opt-out sticks
    // for someone who isn't a contact or account (e.g. a ForgedLife group leader).
    await supabase
      .from("facilitator_welcome_enrollments")
      .update({ unsubscribed_at: now })
      .ilike("email", email)
      .is("unsubscribed_at", null);

    // The Annual Retreat follow-ups: stop the series, cancel anything pending, and
    // record the opt-out on the contact (consent_events), which the line above doesn't.
    await unsubscribeFromRetreat(email, { ip, userAgent: ua, via: "email_preferences" });

    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to process opt-out.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
