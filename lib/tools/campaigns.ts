import {
  cancelCampaign,
  createCampaign,
  getCampaign,
  getCampaignStats,
  getMarketingSettings,
  listCampaigns,
  previewCampaign,
  renderCampaignPreview,
  scheduleCampaign,
  sendCampaignTest,
  staffEmails,
  updateCampaign,
  updateMarketingSettings,
} from "@/lib/email/campaigns/server";
import type { ToolDef } from "./types";

// Email campaigns through the connector. ChatGPT/Claude drafts, previews and
// test-sends (to staff only); scheduling, cancelling and settings need approval
// (preview → mjg_confirm). The sender re-checks opt-outs at send time and every
// email carries one-click unsubscribe + the postal address.

const AUDIENCE_SCHEMA = {
  type: "object",
  description:
    "Who gets it. Default: newsletter subscribers among contacts. Opted-out, suppressed (unsubscribed/bounced/complained) and duplicate addresses are always removed.",
  properties: {
    sources: { type: "array", items: { type: "string", enum: ["contacts", "participants", "profiles"] }, description: "Where recipients come from (default [\"contacts\"])." },
    requireNewsletter: {
      type: "boolean",
      description: "true (default): only people with newsletter permission. false: a ONE-TIME announcement to everyone selected who hasn't opted out (e.g. introducing an imported list). Don't use false for regular newsletters.",
    },
    tagsAny: { type: "array", items: { type: "string" }, description: "Only contacts/participants with any of these tags (e.g. [\"tifp\"])." },
    excludeTags: { type: "array", items: { type: "string" } },
    roles: { type: "array", items: { type: "string" }, description: "Member accounts with these roles (profiles source only)." },
  },
};

const CONTENT_PROPS = {
  name: { type: "string", description: "Internal name." },
  subject: { type: "string", description: "Subject line. Supports {{first_name|Friend}}." },
  preheader: { type: "string", description: "Inbox preview text." },
  html: {
    type: "string",
    description:
      "Email body HTML. A fragment is wrapped in the branded MJG layout; a full <html> document is used as is. Merge fields: {{first_name|fallback}}, {{email}}. The unsubscribe link and postal address are added automatically. Images: upload with media_upload_image and use the returned url.",
  },
  templateId: { type: "string", description: "Start from an email template instead of html (list_email_templates)." },
  fromName: { type: "string", description: "Sender name (default from campaign settings)." },
  replyTo: { type: "string", description: "Reply-to address (default from campaign settings)." },
  audience: AUDIENCE_SCHEMA,
};

const campaignRecord = { entity: "email_campaign", id: (a: any, r?: any) => a?.id ?? r?.id };

const list: ToolDef = {
  name: "campaign_list",
  title: "List email campaigns",
  description: "Email campaigns, newest first, with status, schedule, audience and results (sent, delivered, opened, clicked, bounced, unsubscribed). This is the campaign history.",
  domain: "email",
  inputSchema: { type: "object", properties: { limit: { type: "number", description: "Max rows (default 25, max 100)." } } },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { limit?: number }) => {
    const rows = await listCampaigns(Math.min(100, Math.max(1, a.limit ?? 25)));
    return rows.map((c) => ({ id: c.id, name: c.name, subject: c.subject, status: c.status, scheduledAt: c.scheduled_at, finishedAt: c.send_finished_at, audience: c.audienceSummary, stats: c.stats }));
  },
};

const get: ToolDef = {
  name: "campaign_get",
  title: "Get a campaign",
  description: "One campaign: content, audience, status, test-send record and results so far.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string }) => {
    const [c, stats] = await Promise.all([getCampaign(a.id), getCampaignStats(a.id)]);
    return { ...c, stats };
  },
};

const preview: ToolDef = {
  name: "campaign_preview",
  title: "Preview a campaign",
  description:
    "Before approval: how many people are eligible right now (and how many were removed and why), a sample of addresses, whether it's ready to schedule (and what's missing), warnings, and a private web preview link of the branded email. Pass includeHtml to get the rendered HTML too.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: { type: "string" }, includeHtml: { type: "boolean" } }, required: ["id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string; includeHtml?: boolean }) => {
    const p = await previewCampaign(a.id);
    if (!a.includeHtml) return p;
    const rendered = await renderCampaignPreview(a.id);
    return { ...p, renderedSubject: rendered.subject, html: rendered.html };
  },
};

const create: ToolDef = {
  name: "campaign_create",
  title: "Create a campaign draft",
  description: "Creates a DRAFT email campaign. Nothing is sent. Next: campaign_preview, campaign_send_test, then campaign_schedule (needs approval).",
  domain: "email",
  inputSchema: { type: "object", properties: CONTENT_PROPS, required: ["name"] },
  risk: "write",
  minRole: "super_admin",
  record: campaignRecord,
  run: async (a, ctx) => {
    const c = await createCampaign(a, ctx.actorId);
    return { id: c.id, name: c.name, status: c.status, audience: c.audience, next: "campaign_preview, then campaign_send_test." };
  },
};

const update: ToolDef = {
  name: "campaign_update",
  title: "Edit a campaign",
  description:
    "Edits a campaign that hasn't started sending. Pass only what changes. Editing a SCHEDULED campaign unschedules it (back to draft; it needs approving again). Changing subject/preheader/html needs a new test send before scheduling.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: { type: "string" }, ...CONTENT_PROPS }, required: ["id"] },
  risk: "write",
  minRole: "super_admin",
  record: campaignRecord,
  run: async (a, ctx) => {
    const { id, ...rest } = a;
    const c = await updateCampaign(id, rest, ctx.actorId);
    return { id: c.id, status: c.status, contentUpdatedAt: c.content_updated_at, testIsCurrent: Boolean(c.test_sent_at && c.test_sent_at >= c.content_updated_at) };
  },
};

const sendTest: ToolDef = {
  name: "campaign_send_test",
  title: "Send a campaign test",
  description:
    "Sends the campaign to up to 5 STAFF addresses (Super Admin / Admin accounts) with a [Test] subject prefix. Required before scheduling, and again after content changes.",
  domain: "email",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" }, to: { type: "array", items: { type: "string" }, description: "Staff email addresses. Omit to send to yourself." } },
    required: ["id"],
  },
  risk: "write",
  minRole: "super_admin",
  record: campaignRecord,
  run: async (a: { id: string; to?: string[] }, ctx) => {
    const to = a.to?.length ? a.to : [ctx.actorEmail];
    return sendCampaignTest(a.id, to, { actorId: ctx.actorId, restrictTo: await staffEmails() });
  },
};

const schedule: ToolDef = {
  name: "campaign_schedule",
  title: "Approve and schedule a campaign",
  description:
    "Approves a campaign and schedules it to send at sendAt (ISO 8601 with a time zone), or within ~2 minutes if omitted. Also reschedules a scheduled campaign. Needs approval: the preview shows the subject, eligible count, exclusions and any blocking problems. Requires a current test send and the postal address in campaign settings.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: { type: "string" }, sendAt: { type: "string" } }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  record: campaignRecord,
  summarize: (a: { id: string; sendAt?: string }) => `Send email campaign ${a.id} ${a.sendAt ? `at ${a.sendAt}` : "now"}`,
  preview: async (a: { id: string; sendAt?: string }) => {
    const p = await previewCampaign(a.id);
    return {
      action: a.sendAt ? `Send at ${new Date(a.sendAt).toISOString()}` : "Send now",
      subject: p.subject,
      fromName: p.fromName,
      audience: p.audience,
      eligibleRecipients: p.eligible,
      removed: p.excluded,
      sample: p.sample,
      testSentAt: p.testSentAt,
      webPreviewUrl: p.webPreviewUrl,
      blockingProblems: p.problems,
      warnings: p.warnings,
    };
  },
  run: async (a: { id: string; sendAt?: string }, ctx) => {
    const when = a.sendAt ? new Date(a.sendAt) : new Date();
    if (Number.isNaN(when.getTime())) throw new Error(`sendAt "${a.sendAt}" isn't a valid date.`);
    const r = await scheduleCampaign(a.id, when, ctx.actorId);
    return { ...r, next: "After it sends, campaign_get / campaign_list show delivery, opens, clicks and unsubscribes." };
  },
};

const cancel: ToolDef = {
  name: "campaign_cancel",
  title: "Cancel a campaign",
  description: "Stops a scheduled campaign, or the rest of one that's sending (emails already sent can't be recalled). Needs approval.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  record: campaignRecord,
  summarize: (a: { id: string }) => `Cancel email campaign ${a.id}`,
  preview: async (a: { id: string }) => {
    const [c, stats] = await Promise.all([getCampaign(a.id), getCampaignStats(a.id)]);
    return { name: c.name, subject: c.subject, status: c.status, scheduledAt: c.scheduled_at, alreadySent: stats.sent };
  },
  run: async (a: { id: string }, ctx) => cancelCampaign(a.id, ctx.actorId),
};

const settingsGet: ToolDef = {
  name: "campaign_settings_get",
  title: "Campaign settings",
  description: "Campaign defaults: the postal mailing address shown in every footer (required before any campaign can be scheduled), sender name and reply-to.",
  domain: "email",
  inputSchema: { type: "object", properties: {} },
  risk: "read",
  minRole: "super_admin",
  run: async () => getMarketingSettings(),
};

const settingsUpdate: ToolDef = {
  name: "campaign_settings_update",
  title: "Change campaign settings",
  description: "Changes campaign defaults: postal mailing address (footer of every campaign), sender name, reply-to. Pass only what changes. Needs approval.",
  domain: "email",
  inputSchema: { type: "object", properties: { mailingAddress: { type: "string" }, fromName: { type: "string" }, replyTo: { type: "string" } } },
  risk: "high",
  minRole: "super_admin",
  summarize: (a) => `Change campaign settings: ${Object.keys(a ?? {}).join(", ") || "nothing"}`,
  preview: async (a) => ({ current: await getMarketingSettings(), change: a }),
  run: async (a: { mailingAddress?: string; fromName?: string; replyTo?: string }, ctx) =>
    updateMarketingSettings({ mailing_address: a.mailingAddress, from_name: a.fromName, reply_to: a.replyTo }, ctx.actorId),
};

export const CAMPAIGN_TOOLS: ToolDef[] = [list, get, preview, create, update, sendTest, schedule, cancel, settingsGet, settingsUpdate];
