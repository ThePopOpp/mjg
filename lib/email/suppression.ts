import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// The marketing suppression list (public.email_suppressions). Every newsletter
// and campaign send must drop these addresses; transactional mail (receipts,
// password resets, a guide someone just asked for) is not affected.

export type SuppressionReason = "unsubscribe" | "bounce" | "complaint" | "imported_opt_out" | "manual";

export function normalizeEmail(value: unknown): string | null {
  const email = String(value ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 254 ? email : null;
}

/** The subset of `emails` that is suppressed, with the reason. */
export async function suppressedEmails(emails: string[]): Promise<Map<string, SuppressionReason>> {
  const list = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)))];
  const out = new Map<string, SuppressionReason>();
  const db = createSupabaseAdminClient();
  for (let i = 0; i < list.length; i += 500) {
    const { data, error } = await db.from("email_suppressions").select("email, reason").in("email", list.slice(i, i + 500));
    if (error) throw new Error(error.message);
    for (const row of data ?? []) out.set(row.email as string, row.reason as SuppressionReason);
  }
  return out;
}

/** Adds an address (idempotent; the first reason recorded is kept). */
export async function suppressEmail(email: string, reason: SuppressionReason, opts: { source?: string; note?: string; actorId?: string | null } = {}) {
  const address = normalizeEmail(email);
  if (!address) return;
  const db = createSupabaseAdminClient();
  const { error } = await db
    .from("email_suppressions")
    .upsert({ email: address, reason, source: opts.source ?? null, note: opts.note ?? null, created_by: opts.actorId ?? null }, { onConflict: "email", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

/**
 * A fresh, confirmed opt-in (double opt-in) lifts an earlier unsubscribe.
 * Bounces, complaints and manual blocks are never lifted automatically.
 */
export async function liftUnsubscribe(email: string): Promise<boolean> {
  const address = normalizeEmail(email);
  if (!address) return false;
  const db = createSupabaseAdminClient();
  const { data, error } = await db.from("email_suppressions").delete().eq("email", address).in("reason", ["unsubscribe", "imported_opt_out"]).select("id");
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** Leaving the newsletter / all marketing: suppress, and mark every live contact with that address. */
export async function recordMarketingOptOut(email: string, meta: { source: string; ip?: string | null; userAgent?: string | null }) {
  const address = normalizeEmail(email);
  if (!address) return;
  await suppressEmail(address, "unsubscribe", { source: meta.source });
  const db = createSupabaseAdminClient();
  const now = new Date().toISOString();
  const { data: contacts } = await db.from("contacts").select("id, newsletter_status").ilike("email", address).is("deleted_at", null);
  for (const c of contacts ?? []) {
    await db
      .from("contacts")
      .update({ email_opt_in: false, email_opt_out_at: now, newsletter_status: "unsubscribed", newsletter_status_at: now })
      .eq("id", c.id);
    if (c.newsletter_status === "subscribed" || c.newsletter_status === "pending") {
      await db.from("consent_events").insert({
        entity_type: "contact",
        entity_id: c.id,
        channel: "email",
        event_type: "opt_out",
        source: "web_form",
        form_type: "newsletter",
        ip_address: meta.ip ?? null,
        user_agent: meta.userAgent ?? null,
        metadata: { via: meta.source },
      });
    }
  }
}
