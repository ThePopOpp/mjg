import { upsertContactByEmail } from "@/lib/contacts/upsert";
import { sendSmtpEmail } from "@/lib/email/smtp";
import { liftUnsubscribe, normalizeEmail, suppressedEmails } from "@/lib/email/suppression";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { NEWSLETTER_CONSENT_TEXT, signNewsletterConfirm, verifyNewsletterConfirm } from "./token";

// /newsletter: request → confirmation email → confirm (double opt-in).
// The request reveals nothing about whether an address is already on the list:
// the visitor always sees "check your inbox".

const SOURCE = "newsletter";
const RESEND_AFTER_MS = 10 * 60_000;

function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://michaeljgauthier.com").replace(/\/$/, "");
}

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function renderConfirmEmail(input: { firstName: string | null; confirmUrl: string; siteUrl: string }) {
  const P = "padding:0 40px 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:#3a3632;";
  const hi = input.firstName ? `Hi ${esc(input.firstName)},` : "Hi,";
  const html = `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">One click to confirm your subscription.</div>
<div style="background:#faf8f4;padding:24px 0;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8f4;"><tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border-radius:12px;overflow:hidden;">
      <tr><td style="padding:28px 40px 0;text-align:center;"><img src="${esc(input.siteUrl)}/mjg-logos/mjg_black_white.png" width="120" alt="Michael J. Gauthier" style="width:120px;height:auto;border:0;" /></td></tr>
      <tr><td style="padding:18px 40px 0;"><hr style="border:none;border-top:1px solid #eee7db;margin:0;" /></td></tr>
      <tr><td style="padding:22px 40px 14px;text-align:center;"><p style="margin:0;font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#b9975a;font-weight:700;">Confirm your subscription</p></td></tr>
      <tr><td style="${P}">${hi}</td></tr>
      <tr><td style="${P}">Thanks for asking to receive the Stewardship Blueprint newsletter. Please confirm it was you:</td></tr>
      <tr><td style="padding:8px 40px 22px;text-align:center;"><a href="${esc(input.confirmUrl)}" style="display:inline-block;background:#c9aa70;color:#10110f;text-decoration:none;padding:15px 34px;border-radius:8px;font-size:15px;font-weight:700;">Confirm my subscription &rarr;</a></td></tr>
      <tr><td style="${P}">If you didn't ask for this, ignore this email and you won't hear from us. The link works for 7 days.</td></tr>
      <tr><td style="padding:10px 40px 30px;">
        <hr style="border:none;border-top:1px solid #eee7db;margin:0 0 16px;" />
        <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:15px;color:#111111;font-weight:700;">Michael J. Gauthier</p>
        <p style="margin:3px 0 0;font-size:12px;"><a href="${esc(input.siteUrl)}" style="color:#8a8275;text-decoration:none;">MichaelJGauthier.com</a></p>
        <p style="margin:14px 0 0;font-size:11px;line-height:1.6;color:#a39b8e;">You're receiving this one email because this address was entered on our newsletter page.</p>
      </td></tr>
    </table>
  </td></tr></table>
</div>`;
  const text = `${hi}\n\nThanks for asking to receive the Stewardship Blueprint newsletter. Please confirm it was you:\n\n${input.confirmUrl}\n\nIf you didn't ask for this, ignore this email and you won't hear from us. The link works for 7 days.\n\nMichael J. Gauthier\n${input.siteUrl}`;
  return { subject: "Please confirm your subscription", html, text };
}

export type RequestResult = { sent: boolean; reason?: "already_subscribed" | "blocked" | "recently_sent" | "send_failed" };

export async function requestNewsletter(input: { email: string; firstName: string | null }): Promise<RequestResult> {
  const email = normalizeEmail(input.email);
  if (!email) throw new Error("Invalid email.");
  const db = createSupabaseAdminClient();

  // Bounced or complained addresses can't be re-added from a web form.
  const suppressed = await suppressedEmails([email]);
  const reason = suppressed.get(email);
  if (reason === "bounce" || reason === "complaint" || reason === "manual") return { sent: false, reason: "blocked" };

  // A contact record either way (no newsletter permission yet, nothing else changes).
  const contact = await upsertContactByEmail({ email, firstName: input.firstName, source: SOURCE, tag: SOURCE, marketingConsent: false });
  const { data: row } = await db.from("contacts").select("newsletter_status, newsletter_status_at").eq("id", contact.id).maybeSingle();
  if (row?.newsletter_status === "subscribed") return { sent: false, reason: "already_subscribed" };
  if (row?.newsletter_status === "pending" && row.newsletter_status_at && Date.now() - Date.parse(row.newsletter_status_at) < RESEND_AFTER_MS) {
    return { sent: false, reason: "recently_sent" };
  }

  const base = siteUrl();
  const confirmUrl = `${base}/newsletter/confirm?t=${encodeURIComponent(signNewsletterConfirm(email, input.firstName))}`;
  const mail = renderConfirmEmail({ firstName: input.firstName, confirmUrl, siteUrl: base });
  const result = await sendSmtpEmail({ to: email, subject: mail.subject, html: mail.html, text: mail.text, fromName: "Michael J. Gauthier" }).catch((e: unknown) => ({
    ok: false,
    skipped: false,
    reason: e instanceof Error ? e.message : String(e),
    messageId: undefined,
  }));
  await db.from("email_send_logs").insert({
    recipient_email: email,
    recipient_name: input.firstName,
    recipient_type: "contact",
    subject: mail.subject,
    status: result.ok ? "sent" : result.skipped ? "skipped" : "failed",
    provider: "smtp",
    error_message: result.ok ? null : (result.reason ?? null),
  });
  if (!result.ok) return { sent: false, reason: "send_failed" };

  // Pending only once the email is out. Never downgrades an unsubscribe on its
  // own: that changes only when they confirm.
  if (row?.newsletter_status !== "unsubscribed") {
    await db.from("contacts").update({ newsletter_status: "pending", newsletter_status_at: new Date().toISOString() }).eq("id", contact.id);
  }
  return { sent: true };
}

export type ConfirmResult = { ok: true; already: boolean } | { ok: false; error: "invalid" | "blocked" };

export async function confirmNewsletter(token: string, meta: { ip: string | null; userAgent: string | null }): Promise<ConfirmResult> {
  const claim = verifyNewsletterConfirm(token);
  if (!claim) return { ok: false, error: "invalid" };
  const email = claim.email;
  const db = createSupabaseAdminClient();

  const suppressed = await suppressedEmails([email]);
  const reason = suppressed.get(email);
  if (reason === "bounce" || reason === "complaint" || reason === "manual") return { ok: false, error: "blocked" };

  const contact = await upsertContactByEmail({ email, firstName: claim.firstName, source: SOURCE, tag: SOURCE, marketingConsent: true });
  const { data: row } = await db.from("contacts").select("newsletter_status").eq("id", contact.id).maybeSingle();
  if (row?.newsletter_status === "subscribed") return { ok: true, already: true };

  const now = new Date().toISOString();
  const { error } = await db
    .from("contacts")
    .update({ newsletter_status: "subscribed", newsletter_status_at: now, newsletter_source: claim.campaignId ? "campaign_join_link" : "newsletter_double_opt_in", email_opt_in: true, email_opt_out_at: null })
    .eq("id", contact.id);
  if (error) throw new Error(error.message);
  // A confirmed, fresh opt-in lifts an earlier unsubscribe (never a bounce or complaint).
  const lifted = await liftUnsubscribe(email);

  await db.from("consent_events").insert({
    entity_type: "contact",
    entity_id: contact.id,
    channel: "email",
    event_type: "opt_in",
    source: "web_form",
    form_type: "newsletter",
    disclosure_text: NEWSLETTER_CONSENT_TEXT,
    ip_address: meta.ip,
    user_agent: meta.userAgent,
    metadata: { double_opt_in: true, ...(claim.campaignId ? { campaign_id: claim.campaignId, via: "campaign_join_link" } : {}), requested_at: new Date(claim.requestedAt).toISOString(), previously_unsubscribed: row?.newsletter_status === "unsubscribed" || lifted },
  });
  return { ok: true, already: false };
}
