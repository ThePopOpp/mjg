// Email campaigns: the pure rules (no database, no network), shared by the
// dashboard, the MCP tools, the sender and the tests.

export type CampaignSource = "contacts" | "participants" | "profiles";

export type CampaignAudience = {
  /** Where recipients come from. Default: contacts. */
  sources: CampaignSource[];
  /**
   * true (default): only people with newsletter permission. Contacts need
   * newsletter_status = subscribed; participants need future_updates_opt_in.
   * Member accounts (profiles) have no newsletter flag, so they're only
   * included when they're also a subscribed contact or participant.
   * false: a one-time announcement to everyone in the selection who hasn't
   * opted out (e.g. an introduction to an imported list). Use sparingly.
   */
  requireNewsletter: boolean;
  /** Contacts/participants with ANY of these tags. Empty = no tag filter. */
  tagsAny?: string[];
  /** Leave out anyone with any of these tags. */
  excludeTags?: string[];
  /** Member accounts with these roles only (profiles source). */
  roles?: string[];
};

export const AUDIENCE_SOURCES: CampaignSource[] = ["contacts", "participants", "profiles"];

const tagList = (v: unknown) =>
  Array.isArray(v) ? [...new Set(v.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 50) : [];

/** Cleans an audience from any input (MCP, dashboard, DB). */
export function normalizeAudience(input: unknown): CampaignAudience {
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sources = Array.isArray(a.sources) ? (a.sources.filter((s) => AUDIENCE_SOURCES.includes(s as CampaignSource)) as CampaignSource[]) : [];
  return {
    sources: sources.length ? [...new Set(sources)] : ["contacts"],
    requireNewsletter: a.requireNewsletter !== false,
    tagsAny: tagList(a.tagsAny),
    excludeTags: tagList(a.excludeTags),
    roles: tagList(a.roles),
  };
}

export function describeAudience(a: CampaignAudience): string {
  const who = a.sources.map((s) => (s === "contacts" ? "contacts" : s === "participants" ? "participants" : "member accounts")).join(" + ");
  const parts = [`${a.requireNewsletter ? "Newsletter subscribers among" : "Everyone not opted out among"} ${who}`];
  if (a.tagsAny?.length) parts.push(`tagged ${a.tagsAny.join(" or ")}`);
  if (a.excludeTags?.length) parts.push(`excluding ${a.excludeTags.join(", ")}`);
  if (a.roles?.length && a.sources.includes("profiles")) parts.push(`roles ${a.roles.join(", ")}`);
  return parts.join(", ");
}

export type Candidate = {
  email: string;
  firstName: string | null;
  source: CampaignSource;
  contactId?: string | null;
  participantId?: string | null;
  profileId?: string | null;
  /** This record carries newsletter permission. */
  hasNewsletter: boolean;
};

export type Recipient = {
  email: string;
  firstName: string | null;
  contactId: string | null;
  participantId: string | null;
  profileId: string | null;
};

export type BlockReason = "suppressed" | "opted_out";

/**
 * Merges candidates from every source into one list: one entry per email,
 * blocked addresses removed, permission required when the audience says so
 * (an email counts as permitted if ANY of its records has newsletter permission).
 */
export function mergeAudience(candidates: Candidate[], blocked: Map<string, BlockReason>, a: CampaignAudience) {
  const byEmail = new Map<string, { r: Recipient; permitted: boolean }>();
  let duplicates = 0;
  for (const c of candidates) {
    const email = c.email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
    const prior = byEmail.get(email);
    if (prior) {
      duplicates++;
      prior.permitted ||= c.hasNewsletter;
      prior.r.firstName ||= c.firstName;
      prior.r.contactId ||= c.contactId ?? null;
      prior.r.participantId ||= c.participantId ?? null;
      prior.r.profileId ||= c.profileId ?? null;
      continue;
    }
    byEmail.set(email, {
      permitted: c.hasNewsletter,
      r: { email, firstName: c.firstName, contactId: c.contactId ?? null, participantId: c.participantId ?? null, profileId: c.profileId ?? null },
    });
  }
  const recipients: Recipient[] = [];
  const excluded = { suppressed: 0, optedOut: 0, noPermission: 0, duplicates };
  for (const [email, { r, permitted }] of byEmail) {
    const block = blocked.get(email);
    if (block === "suppressed") excluded.suppressed++;
    else if (block === "opted_out") excluded.optedOut++;
    else if (a.requireNewsletter && !permitted) excluded.noPermission++;
    else recipients.push(r);
  }
  recipients.sort((x, y) => x.email.localeCompare(y.email));
  return { recipients, excluded };
}

// ── Rendering ────────────────────────────────────────────────────────────────

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** {{first_name}}, {{first_name|there}} (default), {{email}}, {{unsubscribe_url}}, {{site_url}}. Unknown fields render empty. */
export function mergeFields(template: string, data: Record<string, string | null | undefined>, escape = true): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_m, key: string, fallback?: string) => {
    const value = (data[key] ?? "").toString().trim() || (fallback ?? "");
    return escape ? esc(value) : value;
  });
}

export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => `${label.replace(/<[^>]+>/g, "").trim()} (${href})`)
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type RenderInput = {
  subject: string;
  preheader?: string | null;
  html: string;
  firstName: string | null;
  email: string;
  unsubscribeUrl: string;
  mailingAddress: string | null;
  siteUrl: string;
  /** Per-recipient one-click "join the newsletter" link ({{newsletter_confirm_url}}). */
  confirmUrl?: string | null;
  /** Email preferences page ({{preferences_url}}). */
  preferencesUrl?: string | null;
};

/**
 * The legal footer. When the email already carries its own unsubscribe link (a
 * designed template using {{unsubscribe_url}}), only the postal address is added
 * so readers don't see two unsubscribe notices.
 */
function footer(input: RenderInput, bodyHasUnsubscribe = false) {
  if (bodyHasUnsubscribe) {
    return input.mailingAddress
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;"><tr><td style="padding:0 24px 28px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.6;color:#8a8275;">${esc(input.mailingAddress)}</td></tr></table>`
      : "";
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;"><tr><td style="padding:18px 24px 28px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.6;color:#8a8275;">
You're receiving this because you're on the Michael J. Gauthier / Stewardship Blueprint email list.
<a href="${esc(input.unsubscribeUrl)}" style="color:#8a8275;text-decoration:underline;">Unsubscribe</a>${input.mailingAddress ? `<br />${esc(input.mailingAddress)}` : ""}
</td></tr></table>`;
}

function shell(body: string, input: RenderInput) {
  return `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#faf8f4;">
<div style="background:#faf8f4;padding:24px 0;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border-radius:12px;overflow:hidden;">
      <tr><td style="padding:28px 40px 0;text-align:center;"><img src="${esc(input.siteUrl)}/mjg-logos/mjg_black_white.png" width="120" alt="Michael J. Gauthier" style="width:120px;height:auto;border:0;" /></td></tr>
      <tr><td style="padding:18px 40px 0;"><hr style="border:none;border-top:1px solid #eee7db;margin:0;" /></td></tr>
      <tr><td style="padding:22px 40px 26px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:#3a3632;">${body}</td></tr>
      <tr><td style="padding:0 40px 30px;">
        <hr style="border:none;border-top:1px solid #eee7db;margin:0 0 16px;" />
        <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:15px;color:#111111;font-weight:700;">Michael J. Gauthier</p>
        <p style="margin:3px 0 0;font-size:12px;"><a href="${esc(input.siteUrl)}" style="color:#8a8275;text-decoration:none;">MichaelJGauthier.com</a></p>
      </td></tr>
    </table>
  </td></tr></table>
</div>
</body></html>`;
}

/**
 * The email one recipient gets. A full HTML document (e.g. from a designed
 * template) is kept as is; a fragment is wrapped in the MJG shell. Either way
 * the preheader goes first and the unsubscribe + postal-address footer last.
 */
export function renderCampaignEmail(input: RenderInput): { subject: string; html: string; text: string } {
  const data = {
    first_name: input.firstName,
    email: input.email,
    unsubscribe_url: input.unsubscribeUrl,
    site_url: input.siteUrl,
    newsletter_confirm_url: input.confirmUrl ?? `${input.siteUrl}/newsletter`,
    preferences_url: input.preferencesUrl ?? `${input.siteUrl}/email/opt-out`,
  };
  const subject = mergeFields(input.subject, data, false).replace(/[\r\n]+/g, " ").trim();
  const body = mergeFields(input.html, data);
  const pre = input.preheader?.trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(mergeFields(input.preheader, data, false))}</div>`
    : "";
  const own = body.includes(esc(input.unsubscribeUrl)) || body.includes(input.unsubscribeUrl);
  let html: string;
  if (/<\/body>/i.test(body)) {
    html = body.replace(/<body([^>]*)>/i, (m) => `${m}${pre}`).replace(/<\/body>/i, `${footer(input, own)}</body>`);
  } else {
    html = shell(body, input).replace(/<body([^>]*)>/i, (m) => `${m}${pre}`).replace(/<\/body>/i, `${footer(input, own)}</body>`);
  }
  const text = `${htmlToText(body)}\n\n—\nUnsubscribe: ${input.unsubscribeUrl}${input.mailingAddress ? `\n${input.mailingAddress}` : ""}`;
  return { subject, html, text };
}

// ── Scheduling checks ────────────────────────────────────────────────────────

export type ScheduleCheck = {
  status: string;
  subject: string;
  html: string;
  testSentAt: string | null;
  contentUpdatedAt: string;
  mailingAddress: string | null;
  eligible: number;
  when: Date;
  now?: Date;
};

/** Reasons a campaign can't be scheduled yet; empty = ready. */
export function scheduleProblems(c: ScheduleCheck): string[] {
  const now = c.now ?? new Date();
  const out: string[] = [];
  if (!["draft", "scheduled", "cancelled"].includes(c.status)) out.push(`It's ${c.status}; only drafts can be scheduled.`);
  if (!c.subject.trim()) out.push("Add a subject line.");
  if (!c.html.trim()) out.push("Add the email content.");
  if (!c.mailingAddress?.trim()) out.push("Set the postal mailing address for marketing emails (required by law) in Campaign settings.");
  if (!c.testSentAt || Date.parse(c.testSentAt) < Date.parse(c.contentUpdatedAt)) out.push("Send a test of the current version first.");
  if (c.eligible <= 0) out.push("Nobody in this audience can receive it.");
  if (Number.isNaN(c.when.getTime())) out.push("The send time isn't a valid date.");
  else {
    if (c.when.getTime() < now.getTime() - 60_000) out.push("The send time is in the past.");
    if (c.when.getTime() > now.getTime() + 366 * 86_400_000) out.push("The send time is more than a year away.");
  }
  return out;
}

export type RecipientRow = {
  status: string;
  delivered_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  bounced_at: string | null;
  complained_at: string | null;
  unsubscribed_at: string | null;
};

export function campaignStats(rows: RecipientRow[]) {
  const n = (f: (r: RecipientRow) => boolean) => rows.filter(f).length;
  const sent = n((r) => r.status === "sent");
  const delivered = n((r) => Boolean(r.delivered_at));
  const pct = (x: number, of: number) => (of ? Math.round((x / of) * 1000) / 10 : 0);
  const opened = n((r) => Boolean(r.opened_at));
  const clicked = n((r) => Boolean(r.clicked_at));
  return {
    recipients: rows.length,
    queued: n((r) => r.status === "queued" || r.status === "sending"),
    sent,
    failed: n((r) => r.status === "failed"),
    skipped: n((r) => r.status === "skipped"),
    delivered,
    opened,
    clicked,
    bounced: n((r) => Boolean(r.bounced_at)),
    complained: n((r) => Boolean(r.complained_at)),
    unsubscribed: n((r) => Boolean(r.unsubscribed_at)),
    openRate: pct(opened, delivered || sent),
    clickRate: pct(clicked, delivered || sent),
    bounceRate: pct(n((r) => Boolean(r.bounced_at)), sent),
  };
}
