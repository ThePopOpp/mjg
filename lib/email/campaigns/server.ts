import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sendSmtpEmail } from "@/lib/email/smtp";
import { suppressedEmails } from "@/lib/email/suppression";
import { signUnsubscribe } from "@/lib/email/unsubscribe-token";
import { CAMPAIGN_CONFIRM_TTL_MS, signNewsletterConfirm } from "@/lib/newsletter/token";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  campaignStats,
  describeAudience,
  mergeAudience,
  normalizeAudience,
  renderCampaignEmail,
  scheduleProblems,
  type BlockReason,
  type CampaignAudience,
  type Candidate,
  type Recipient,
} from "./core";

// Email campaigns: storage, audience, test sends, approval/scheduling and the
// batch sender. Rules live in ./core (pure, tested).

const db = () => createSupabaseAdminClient();

export function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://michaeljgauthier.com").replace(/\/$/, "");
}

export type Campaign = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  html: string;
  from_name: string | null;
  reply_to: string | null;
  audience: CampaignAudience;
  status: "draft" | "scheduled" | "sending" | "sent" | "cancelled" | "failed";
  scheduled_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  test_sent_at: string | null;
  test_sent_to: string[];
  content_updated_at: string;
  send_started_at: string | null;
  send_finished_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

// ── Settings ─────────────────────────────────────────────────────────────────

export type MarketingSettings = { mailing_address: string | null; from_name: string; reply_to: string | null };

export async function getMarketingSettings(): Promise<MarketingSettings> {
  const { data } = await db().from("marketing_email_settings").select("mailing_address, from_name, reply_to").eq("id", 1).maybeSingle();
  return { mailing_address: data?.mailing_address ?? null, from_name: data?.from_name || "Michael J. Gauthier", reply_to: data?.reply_to ?? null };
}

export async function updateMarketingSettings(patch: Partial<MarketingSettings>, actorId: string | null) {
  const clean: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: actorId };
  if (patch.mailing_address !== undefined) clean.mailing_address = String(patch.mailing_address ?? "").trim().slice(0, 300) || null;
  if (patch.from_name !== undefined) clean.from_name = String(patch.from_name ?? "").trim().slice(0, 80) || "Michael J. Gauthier";
  if (patch.reply_to !== undefined) {
    const r = String(patch.reply_to ?? "").trim();
    if (r && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r)) throw new Error("reply_to must be an email address.");
    clean.reply_to = r || null;
  }
  const { error } = await db().from("marketing_email_settings").upsert({ id: 1, ...clean });
  if (error) throw new Error(error.message);
  return getMarketingSettings();
}

// ── Campaign records ─────────────────────────────────────────────────────────

function row(c: any): Campaign {
  return { ...c, audience: normalizeAudience(c.audience), test_sent_to: c.test_sent_to ?? [] } as Campaign;
}

export async function getCampaign(id: string): Promise<Campaign> {
  const { data, error } = await db().from("email_campaigns").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Campaign not found.");
  return row(data);
}

export async function listCampaigns(limit = 50) {
  const { data, error } = await db()
    .from("email_campaigns")
    .select("id, name, subject, status, scheduled_at, send_started_at, send_finished_at, created_at, updated_at, audience")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((c) => c.id);
  const stats = await statsFor(ids);
  return (data ?? []).map((c) => ({ ...c, audience: normalizeAudience(c.audience), audienceSummary: describeAudience(normalizeAudience(c.audience)), stats: stats.get(c.id) ?? null }));
}

export type CampaignStatsWithConversions = ReturnType<typeof campaignStats> & { confirmed: number; checkIns: number };

/** Per-campaign recipient stats plus conversions (newsletter confirmations via the Join link, Check-Ins after the send). */
export async function statsFor(ids: string[]) {
  const out = new Map<string, CampaignStatsWithConversions>();
  if (!ids.length) return out;
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from("email_campaign_recipients")
      .select("campaign_id, status, delivered_at, opened_at, clicked_at, bounced_at, complained_at, unsubscribed_at")
      .in("campaign_id", ids)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const conv = new Map<string, { confirmed: number; checkIns: number }>();
  const { data: cv, error: cvError } = await db().rpc("campaign_conversions", { p_ids: ids });
  if (cvError) throw new Error(`campaign_conversions: ${cvError.message}`);
  for (const r of (cv ?? []) as { campaign_id: string; confirmed: number; check_ins: number }[]) {
    conv.set(r.campaign_id, { confirmed: Number(r.confirmed) || 0, checkIns: Number(r.check_ins) || 0 });
  }
  for (const id of ids) {
    const mine = rows.filter((r) => r.campaign_id === id);
    if (mine.length) out.set(id, { ...campaignStats(mine), ...(conv.get(id) ?? { confirmed: 0, checkIns: 0 }) });
  }
  return out;
}

export async function getCampaignStats(id: string): Promise<CampaignStatsWithConversions> {
  return (await statsFor([id])).get(id) ?? { ...campaignStats([]), confirmed: 0, checkIns: 0 };
}

export type CampaignInput = {
  name?: string;
  subject?: string;
  preheader?: string | null;
  html?: string;
  templateId?: string;
  fromName?: string | null;
  replyTo?: string | null;
  audience?: unknown;
};

async function templateHtml(templateId: string) {
  const { data, error } = await db().from("email_templates").select("html_body, subject, status").eq("id", templateId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Template not found.");
  return { html: String(data.html_body ?? ""), subject: String(data.subject ?? "") };
}

function checkReplyTo(v: string | null | undefined) {
  const r = String(v ?? "").trim();
  if (r && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r)) throw new Error("replyTo must be an email address.");
  return r || null;
}

export async function createCampaign(input: CampaignInput, actorId: string | null): Promise<Campaign> {
  const fromTemplate = input.templateId ? await templateHtml(input.templateId) : null;
  const html = input.html ?? fromTemplate?.html ?? "";
  if (html.length > 500_000) throw new Error("The email content is too large.");
  const { data, error } = await db()
    .from("email_campaigns")
    .insert({
      name: String(input.name ?? "").trim().slice(0, 160) || "Untitled campaign",
      subject: String(input.subject ?? fromTemplate?.subject ?? "").trim().slice(0, 250),
      preheader: input.preheader ? String(input.preheader).trim().slice(0, 250) : null,
      html,
      from_name: input.fromName ? String(input.fromName).trim().slice(0, 80) : null,
      reply_to: checkReplyTo(input.replyTo),
      audience: normalizeAudience(input.audience),
      created_by: actorId,
      updated_by: actorId,
    })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return row(data);
}

/**
 * Edits a campaign that hasn't started sending. Changing a scheduled campaign
 * unschedules it (it goes back to draft and needs approving again); changing
 * the content also needs a new test send.
 */
export async function updateCampaign(id: string, input: CampaignInput, actorId: string | null): Promise<Campaign> {
  const current = await getCampaign(id);
  if (!["draft", "scheduled", "cancelled", "failed"].includes(current.status)) throw new Error(`This campaign is ${current.status} and can't be edited. Duplicate it instead.`);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { updated_at: now, updated_by: actorId };
  const fromTemplate = input.templateId ? await templateHtml(input.templateId) : null;
  let contentChanged = false;
  if (input.name !== undefined) patch.name = String(input.name).trim().slice(0, 160) || current.name;
  if (input.subject !== undefined && input.subject !== current.subject) (patch.subject = String(input.subject).trim().slice(0, 250)), (contentChanged = true);
  if (input.preheader !== undefined && (input.preheader ?? null) !== current.preheader) (patch.preheader = input.preheader ? String(input.preheader).trim().slice(0, 250) : null), (contentChanged = true);
  const html = input.html ?? fromTemplate?.html;
  if (html !== undefined && html !== current.html) {
    if (html.length > 500_000) throw new Error("The email content is too large.");
    patch.html = html;
    contentChanged = true;
  }
  if (input.fromName !== undefined) patch.from_name = input.fromName ? String(input.fromName).trim().slice(0, 80) : null;
  if (input.replyTo !== undefined) patch.reply_to = checkReplyTo(input.replyTo);
  if (input.audience !== undefined) patch.audience = normalizeAudience(input.audience);
  if (contentChanged) patch.content_updated_at = now;
  if (current.status === "scheduled" || current.status === "cancelled" || current.status === "failed") {
    Object.assign(patch, { status: "draft", scheduled_at: null, approved_by: null, approved_at: null });
  }
  const { data, error } = await db().from("email_campaigns").update(patch).eq("id", id).select("*").single();
  if (error) throw new Error(error.message);
  return row(data);
}

export async function duplicateCampaign(id: string, actorId: string | null) {
  const c = await getCampaign(id);
  return createCampaign({ name: `${c.name} (copy)`, subject: c.subject, preheader: c.preheader, html: c.html, fromName: c.from_name, replyTo: c.reply_to, audience: c.audience }, actorId);
}

export async function deleteCampaign(id: string, actorId: string | null) {
  const c = await getCampaign(id);
  if (c.status === "sending" || c.status === "scheduled") throw new Error("Cancel it first.");
  const { error } = await db().from("email_campaigns").update({ deleted_at: new Date().toISOString(), updated_by: actorId }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Audience ─────────────────────────────────────────────────────────────────

async function pageAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

async function candidatesFor(a: CampaignAudience): Promise<Candidate[]> {
  const client = db();
  const out: Candidate[] = [];
  const tagged = (tags: string[] | null | undefined) => {
    const t = (tags ?? []).map((x) => x.toLowerCase());
    if (a.tagsAny?.length && !a.tagsAny.some((x) => t.includes(x))) return false;
    if (a.excludeTags?.length && a.excludeTags.some((x) => t.includes(x))) return false;
    return true;
  };

  if (a.sources.includes("contacts")) {
    const rows = await pageAll<any>((f, t) =>
      client.from("contacts").select("id, email, first_name, tags, newsletter_status, email_opt_in, status").not("email", "is", null).is("deleted_at", null).neq("status", "archived").range(f, t),
    );
    for (const c of rows) {
      if (!tagged(c.tags)) continue;
      out.push({ email: c.email, firstName: c.first_name, source: "contacts", contactId: c.id, hasNewsletter: c.newsletter_status === "subscribed" });
    }
  }

  if (a.sources.includes("participants")) {
    const rows = await pageAll<any>((f, t) =>
      client.from("participants").select("id, email, first_name, future_updates_opt_in").not("email", "is", null).is("deleted_at", null).range(f, t),
    );
    let tagsById = new Map<string, string[]>();
    if (a.tagsAny?.length || a.excludeTags?.length) {
      const links = await pageAll<any>((f, t) => client.from("participant_tags").select("participant_id, tags(name, deleted_at)").range(f, t));
      tagsById = new Map();
      for (const l of links) {
        const tag = Array.isArray(l.tags) ? l.tags[0] : l.tags;
        if (!tag?.name || tag.deleted_at) continue;
        const list = tagsById.get(l.participant_id) ?? [];
        list.push(String(tag.name).toLowerCase());
        tagsById.set(l.participant_id, list);
      }
    }
    for (const p of rows) {
      if (!tagged(tagsById.get(p.id))) continue;
      out.push({ email: p.email, firstName: p.first_name, source: "participants", participantId: p.id, hasNewsletter: p.future_updates_opt_in === true });
    }
  }

  if (a.sources.includes("profiles")) {
    const rows = await pageAll<any>((f, t) => {
      let q = client.from("profiles").select("id, email, first_name, full_name, role, status").not("email", "is", null).eq("status", "active");
      if (a.roles?.length) q = q.in("role", a.roles);
      return q.range(f, t);
    });
    for (const p of rows) {
      // Accounts carry no tags; a tag filter applies to contacts/participants only.
      if (a.tagsAny?.length) continue;
      out.push({ email: p.email, firstName: p.first_name || String(p.full_name ?? "").split(" ")[0] || null, source: "profiles", profileId: p.id, hasNewsletter: false });
    }
  }
  return out;
}

/** Every address that must not get marketing: suppression list + opted out in any table. */
async function blockedFor(emails: string[]): Promise<Map<string, BlockReason>> {
  const client = db();
  const blocked = new Map<string, BlockReason>();
  const list = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
  for (const [e] of await suppressedEmails(list)) blocked.set(e, "suppressed");
  const optedOut = async (table: string) =>
    pageAll<any>((f, t) => client.from(table).select("email").eq("email_opt_in", false).not("email", "is", null).range(f, t));
  const contactsOut = await pageAll<any>((f, t) =>
    client.from("contacts").select("email").or("email_opt_in.eq.false,newsletter_status.eq.unsubscribed").not("email", "is", null).range(f, t),
  );
  for (const r of [...contactsOut, ...(await optedOut("participants")), ...(await optedOut("profiles"))]) {
    const e = String(r.email).trim().toLowerCase();
    if (!blocked.has(e)) blocked.set(e, "opted_out");
  }
  return blocked;
}

export async function resolveAudience(audience: unknown) {
  const a = normalizeAudience(audience);
  const candidates = await candidatesFor(a);
  const blocked = await blockedFor(candidates.map((c) => c.email));
  const { recipients, excluded } = mergeAudience(candidates, blocked, a);
  return { audience: a, summary: describeAudience(a), recipients, excluded };
}

export async function previewCampaign(id: string) {
  const c = await getCampaign(id);
  const [settings, aud] = await Promise.all([getMarketingSettings(), resolveAudience(c.audience)]);
  const problems = scheduleProblems({
    status: c.status, subject: c.subject, html: c.html, testSentAt: c.test_sent_at, contentUpdatedAt: c.content_updated_at,
    mailingAddress: settings.mailing_address, eligible: aud.recipients.length, when: new Date(Date.now() + 120_000),
  });
  const warnings: string[] = [];
  if (!aud.audience.requireNewsletter) warnings.push("Announcement mode: goes to people WITHOUT newsletter permission (only those who haven't opted out). Use for a one-time introduction, not regular newsletters.");
  if (aud.audience.requireNewsletter && aud.audience.sources.includes("profiles")) warnings.push("Member accounts are only included if they're also newsletter subscribers.");
  if (!/\{\{\s*first_name/.test(c.html) && !/\{\{\s*first_name/.test(c.subject)) warnings.push("Not personalised: no {{first_name}} in the subject or body.");
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    subject: c.subject,
    preheader: c.preheader,
    fromName: c.from_name || settings.from_name,
    replyTo: c.reply_to || settings.reply_to,
    audience: aud.summary,
    eligible: aud.recipients.length,
    excluded: aud.excluded,
    sample: aud.recipients.slice(0, 10).map((r) => r.email),
    testSentAt: c.test_sent_at,
    testIsCurrent: Boolean(c.test_sent_at && Date.parse(c.test_sent_at) >= Date.parse(c.content_updated_at)),
    scheduledAt: c.scheduled_at,
    readyToSchedule: problems.length === 0,
    problems,
    warnings,
    webPreviewUrl: campaignPreviewUrl(c.id),
  };
}

// ── Rendering & sending ──────────────────────────────────────────────────────

function render(c: Campaign, r: { email: string; firstName: string | null }, settings: MarketingSettings) {
  const token = signUnsubscribe(r.email, "newsletter", c.id);
  const base = siteUrl();
  return renderCampaignEmail({
    subject: c.subject,
    preheader: c.preheader,
    html: c.html,
    firstName: r.firstName,
    email: r.email,
    unsubscribeUrl: `${base}/email/unsubscribe?t=${encodeURIComponent(token)}`,
    mailingAddress: settings.mailing_address,
    siteUrl: base,
    confirmUrl: `${base}/newsletter/confirm?t=${encodeURIComponent(signNewsletterConfirm(r.email, r.firstName, Date.now(), { ttlMs: CAMPAIGN_CONFIRM_TTL_MS, campaignId: c.id }))}`,
    preferencesUrl: `${base}/email/opt-out`,
  });
}

function unsubscribeHeaders(c: Campaign, email: string) {
  const token = signUnsubscribe(email, "newsletter", c.id);
  return {
    "List-Unsubscribe": `<${siteUrl()}/api/public/email/unsubscribe?t=${encodeURIComponent(token)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Staff addresses a test may go to through the connector. */
export async function staffEmails(): Promise<Set<string>> {
  const { data } = await db().from("profiles").select("email").in("role", ["super_admin", "admin"]).eq("status", "active");
  return new Set((data ?? []).map((p) => String(p.email).toLowerCase()));
}

/** First names for test recipients: account profile first, then contact record. */
async function testFirstNames(emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const first = (v: unknown) => String(v ?? "").trim().split(/\s+/)[0] ?? "";
  const [{ data: profiles }, { data: contacts }] = await Promise.all([
    db().from("profiles").select("email, full_name").in("email", emails),
    db().from("contacts").select("email, first_name").in("email", emails),
  ]);
  for (const c of contacts ?? []) { const n = first(c.first_name); if (n) out.set(String(c.email).toLowerCase(), n); }
  for (const p of profiles ?? []) { const n = first(p.full_name); if (n) out.set(String(p.email).toLowerCase(), n); }
  return out;
}

export async function sendCampaignTest(id: string, to: string[], opts: { actorId: string | null; restrictTo?: Set<string> }) {
  const c = await getCampaign(id);
  if (!c.subject.trim() || !c.html.trim()) throw new Error("Add a subject and content first.");
  const list = [...new Set(to.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 5);
  if (!list.length) throw new Error("Give at least one test address.");
  for (const e of list) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error(`${e} isn't an email address.`);
    if (opts.restrictTo && !opts.restrictTo.has(e)) throw new Error(`${e} isn't a staff address. Tests through the connector go only to Super Admin / Admin emails.`);
  }
  const [settings, names] = await Promise.all([getMarketingSettings(), testFirstNames(list)]);
  const results: Array<{ email: string; ok: boolean; error?: string }> = [];
  for (const email of list) {
    // Use the tester's own first name, so the greeting looks like the real send.
    const mail = render(c, { email, firstName: names.get(email) ?? null }, settings);
    try {
      const res = await sendSmtpEmail({
        to: email,
        subject: `[Test] ${mail.subject}`,
        html: mail.html,
        text: mail.text,
        fromName: c.from_name || settings.from_name,
        replyTo: c.reply_to || settings.reply_to || undefined,
      });
      results.push({ email, ok: res.ok, error: res.ok ? undefined : res.reason });
    } catch (e) {
      results.push({ email, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (results.some((r) => r.ok)) {
    await db().from("email_campaigns").update({ test_sent_at: new Date().toISOString(), test_sent_to: list, updated_by: opts.actorId }).eq("id", id);
  }
  return { sent: results.filter((r) => r.ok).length, results, note: "Each test uses the recipient's own first name (from their account or contact record) and carries a [Test] subject prefix." };
}

export async function scheduleCampaign(id: string, when: Date, actorId: string | null) {
  const c = await getCampaign(id);
  const [settings, aud] = await Promise.all([getMarketingSettings(), resolveAudience(c.audience)]);
  const problems = scheduleProblems({
    status: c.status, subject: c.subject, html: c.html, testSentAt: c.test_sent_at, contentUpdatedAt: c.content_updated_at,
    mailingAddress: settings.mailing_address, eligible: aud.recipients.length, when,
  });
  if (problems.length) throw new Error(`Can't schedule yet: ${problems.join(" ")}`);
  const sendAt = when.getTime() < Date.now() ? new Date() : when;
  const now = new Date().toISOString();
  const { data, error } = await db()
    .from("email_campaigns")
    .update({ status: "scheduled", scheduled_at: sendAt.toISOString(), approved_by: actorId, approved_at: now, last_error: null, updated_at: now, updated_by: actorId })
    .eq("id", id)
    .in("status", ["draft", "scheduled", "cancelled"])
    .select("id, status, scheduled_at")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The campaign changed while scheduling. Check it and try again.");
  return { id: data.id, status: data.status, scheduledAt: data.scheduled_at, eligibleNow: aud.recipients.length, note: "The audience is checked again at send time; anyone who opts out before then is skipped." };
}

export async function cancelCampaign(id: string, actorId: string | null) {
  const c = await getCampaign(id);
  if (c.status !== "scheduled" && c.status !== "sending") throw new Error(`It's ${c.status}; only scheduled or sending campaigns can be cancelled.`);
  const now = new Date().toISOString();
  await db().from("email_campaigns").update({ status: "cancelled", updated_at: now, updated_by: actorId }).eq("id", id).in("status", ["scheduled", "sending"]);
  const { data: skipped } = await db()
    .from("email_campaign_recipients")
    .update({ status: "skipped", skip_reason: "cancelled" })
    .eq("campaign_id", id)
    .eq("status", "queued")
    .select("id");
  const stats = await getCampaignStats(id);
  return { id, status: "cancelled", notSent: (skipped ?? []).length, alreadySent: stats.sent };
}

/** Takes the audience at send time and queues it (idempotent per email). */
async function snapshotRecipients(c: Campaign) {
  const { recipients } = await resolveAudience(c.audience);
  const rows = recipients.map((r: Recipient) => ({
    campaign_id: c.id, email: r.email, first_name: r.firstName, contact_id: r.contactId, participant_id: r.participantId, profile_id: r.profileId,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db().from("email_campaign_recipients").upsert(rows.slice(i, i + 500), { onConflict: "campaign_id,email", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return rows.length;
}

const SEND_GAP_MS = 550; // Resend's default limit is 2 requests/second.

/**
 * One run of the sender (Coolify scheduled task, every couple of minutes).
 * Starts due campaigns, then sends queued recipients until the time budget is
 * used. Safe to run concurrently: campaigns and recipients are claimed with
 * conditional updates, so nobody is emailed twice.
 */
export async function processDueCampaigns(opts: { budgetMs?: number; maxSends?: number } = {}) {
  const started = Date.now();
  const budget = opts.budgetMs ?? 50_000;
  const maxSends = opts.maxSends ?? 90;
  const client = db();
  const report = { started: [] as string[], sent: 0, failed: 0, skipped: 0, finished: [] as string[], errors: [] as string[] };

  // 1. Claim due scheduled campaigns and snapshot their audience.
  const { data: due } = await client
    .from("email_campaigns")
    .select("id")
    .eq("status", "scheduled")
    .lte("scheduled_at", new Date().toISOString())
    .is("deleted_at", null)
    .limit(5);
  for (const d of due ?? []) {
    const { data: claimed } = await client
      .from("email_campaigns")
      .update({ status: "sending", send_started_at: new Date().toISOString() })
      .eq("id", d.id)
      .eq("status", "scheduled")
      .select("*")
      .maybeSingle();
    if (!claimed) continue;
    try {
      const n = await snapshotRecipients(row(claimed));
      report.started.push(`${claimed.id} (${n} recipients)`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await client.from("email_campaigns").update({ status: "failed", last_error: `Couldn't build the audience: ${msg}` }).eq("id", d.id);
      report.errors.push(msg);
    }
  }

  // 2. Send queued recipients of campaigns that are sending.
  const { data: active } = await client.from("email_campaigns").select("*").eq("status", "sending").is("deleted_at", null).order("send_started_at", { ascending: true }).limit(5);
  const settings = await getMarketingSettings();
  let sends = 0;
  for (const raw of active ?? []) {
    const c = row(raw);
    // A run that died mid-send leaves rows in "sending": never resend them (they may have gone out).
    await client
      .from("email_campaign_recipients")
      .update({ status: "failed", error: "Interrupted while sending; not retried to avoid a duplicate." })
      .eq("campaign_id", c.id)
      .eq("status", "sending")
      .lt("created_at", new Date(Date.now() - 15 * 60_000).toISOString())
      .is("sent_at", null);

    while (sends < maxSends && Date.now() - started < budget) {
      const { data: batch } = await client.from("email_campaign_recipients").select("id, email, first_name").eq("campaign_id", c.id).eq("status", "queued").limit(20);
      if (!batch?.length) break;
      // Re-check right before sending: someone may have unsubscribed since the snapshot.
      const blocked = await blockedFor(batch.map((b) => b.email));
      for (const r of batch) {
        if (sends >= maxSends || Date.now() - started >= budget) break;
        // Stop at once if the campaign was cancelled meanwhile.
        const { data: still } = await client.from("email_campaigns").select("status").eq("id", c.id).maybeSingle();
        if (still?.status !== "sending") break;
        if (blocked.has(r.email)) {
          await client.from("email_campaign_recipients").update({ status: "skipped", skip_reason: blocked.get(r.email) }).eq("id", r.id).eq("status", "queued");
          report.skipped++;
          continue;
        }
        const { data: mine } = await client.from("email_campaign_recipients").update({ status: "sending" }).eq("id", r.id).eq("status", "queued").select("id").maybeSingle();
        if (!mine) continue;
        const mail = render(c, { email: r.email, firstName: r.first_name }, settings);
        try {
          const res = await sendSmtpEmail({
            to: r.email,
            subject: mail.subject,
            html: mail.html,
            text: mail.text,
            fromName: c.from_name || settings.from_name,
            replyTo: c.reply_to || settings.reply_to || undefined,
            headers: unsubscribeHeaders(c, r.email),
          });
          if (res.ok) {
            await client.from("email_campaign_recipients").update({ status: "sent", sent_at: new Date().toISOString(), provider_message_id: res.messageId ?? null }).eq("id", r.id);
            report.sent++;
          } else {
            await client.from("email_campaign_recipients").update({ status: "failed", error: res.reason ?? "Not sent." }).eq("id", r.id);
            report.failed++;
          }
        } catch (e) {
          await client.from("email_campaign_recipients").update({ status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }).eq("id", r.id);
          report.failed++;
        }
        sends++;
        await new Promise((res) => setTimeout(res, SEND_GAP_MS));
      }
    }
    const { count } = await client.from("email_campaign_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).in("status", ["queued", "sending"]);
    if (!count) {
      await client.from("email_campaigns").update({ status: "sent", send_finished_at: new Date().toISOString() }).eq("id", c.id).eq("status", "sending");
      report.finished.push(c.id);
    }
  }
  return report;
}

export async function markCampaignUnsubscribe(campaignId: string, email: string) {
  await db()
    .from("email_campaign_recipients")
    .update({ unsubscribed_at: new Date().toISOString() })
    .eq("campaign_id", campaignId)
    .eq("email", email.trim().toLowerCase())
    .is("unsubscribed_at", null);
}

// ── Web preview (for approval) ───────────────────────────────────────────────

function previewSecret() {
  const base = process.env.MCP_OAUTH_SECRET || process.env.SUPABASE_JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base) throw new Error("Preview signing secret is not configured.");
  return createHash("sha256").update(`campaign-preview:${base}`).digest("hex");
}

export function campaignPreviewUrl(id: string, hours = 72) {
  const exp = Date.now() + Math.min(168, Math.max(1, hours)) * 3_600_000;
  const sig = createHmac("sha256", previewSecret()).update(`${id}\n${exp}`).digest("base64url");
  return `${siteUrl()}/email/campaign-preview/${id}?exp=${exp}&sig=${sig}`;
}

export function verifyCampaignPreview(id: string, exp: number, sig: string) {
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const expected = Buffer.from(createHmac("sha256", previewSecret()).update(`${id}\n${exp}`).digest("base64url"));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function renderCampaignPreview(id: string) {
  const c = await getCampaign(id);
  const settings = await getMarketingSettings();
  return render(c, { email: "preview@example.com", firstName: "Friend" }, settings);
}
