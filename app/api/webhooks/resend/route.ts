import { NextResponse } from "next/server";
import { recipientUpdate, verifySvix, type ResendEvent } from "@/lib/email/resend-webhook";
import { recordMarketingOptOut, suppressEmail } from "@/lib/email/suppression";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Resend delivery events (delivered / opened / clicked / bounced / complained).
 * Configure in Resend → Webhooks → https://<site>/api/webhooks/resend, and put
 * its signing secret in RESEND_WEBHOOK_SECRET. Every event is stored once
 * (deduped on svix-id); campaign recipients get their tracking columns set;
 * hard bounces and spam complaints go on the suppression list.
 */
export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook not configured." }, { status: 503 });
  const body = await request.text();
  const svixId = request.headers.get("svix-id");
  const ok = verifySvix(secret, { id: svixId, timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") }, body);
  if (!ok) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  let event: ResendEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Bad JSON." }, { status: 400 });
  }
  const db = createSupabaseAdminClient();
  const messageId = event.data?.email_id ?? null;
  const to = Array.isArray(event.data?.to) ? event.data?.to[0] : event.data?.to;
  const email = to ? String(to).trim().toLowerCase() : null;
  const at = event.created_at && !Number.isNaN(Date.parse(event.created_at)) ? new Date(event.created_at).toISOString() : new Date().toISOString();

  const { data: recipient } = messageId
    ? await db.from("email_campaign_recipients").select("id, campaign_id, open_count, click_count, opened_at, clicked_at").eq("provider_message_id", messageId).maybeSingle()
    : { data: null };

  const { error: insertError } = await db.from("email_events").insert({
    provider: "resend",
    provider_event_id: svixId,
    type: event.type,
    message_id: messageId,
    email,
    campaign_id: recipient?.campaign_id ?? null,
    payload: event,
  });
  // Duplicate delivery of the same event: already handled.
  if (insertError?.code === "23505") return NextResponse.json({ ok: true, duplicate: true });
  if (insertError) return NextResponse.json({ error: insertError.message }, { status: 500 });

  const update = recipientUpdate(event, at);
  if (update && recipient) {
    const set: Record<string, unknown> = { ...update.set };
    // Keep the FIRST open/click time; count every one.
    if (update.counter === "open_count") {
      if (recipient.opened_at) delete set.opened_at;
      set.open_count = (recipient.open_count ?? 0) + 1;
    }
    if (update.counter === "click_count") {
      if (recipient.clicked_at) delete set.clicked_at;
      set.click_count = (recipient.click_count ?? 0) + 1;
      // A click implies the email was opened (images may be blocked).
      if (!recipient.opened_at) set.opened_at = at;
    }
    await db.from("email_campaign_recipients").update(set).eq("id", recipient.id);
  }
  if (update?.suppress && email) {
    await suppressEmail(email, update.suppress, { source: "resend_webhook", note: event.type });
    if (update.suppress === "complaint") await recordMarketingOptOut(email, { source: "spam_complaint" }).catch(() => undefined);
  }
  return NextResponse.json({ ok: true });
}
