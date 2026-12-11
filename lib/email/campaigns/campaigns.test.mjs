// npm run test:publishing (runs with the publishing tests)
// Campaign rules: audience merge (opt-outs always win, no duplicates), rendering
// (unsubscribe + address footer, merge fields escaped), schedule gate, stats,
// Resend webhook signatures and the campaign unsubscribe token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env.EMAIL_UNSUBSCRIBE_SECRET ||= "test-unsub-secret";

const core = await import("./core.ts");
const { verifySvix, recipientUpdate } = await import("../resend-webhook.ts");
const { signUnsubscribe, verifyUnsubscribe } = await import("../unsubscribe-token.ts");
const { TOOLS } = await import("../../tools/index.ts");

const cand = (email, o = {}) => ({ email, firstName: null, source: "contacts", hasNewsletter: true, ...o });

test("audience: suppressed and opted-out addresses never get through, even when subscribed", () => {
  const a = core.normalizeAudience({});
  const blocked = new Map([["gone@x.com", "suppressed"], ["out@x.com", "opted_out"]]);
  const { recipients, excluded } = core.mergeAudience([cand("ok@x.com"), cand("Gone@X.com"), cand("out@x.com")], blocked, a);
  assert.deepEqual(recipients.map((r) => r.email), ["ok@x.com"]);
  assert.equal(excluded.suppressed, 1);
  assert.equal(excluded.optedOut, 1);
});

test("audience: one email per person; permitted if any record has permission", () => {
  const a = core.normalizeAudience({ sources: ["contacts", "participants"] });
  const { recipients, excluded } = core.mergeAudience(
    [cand("a@x.com", { hasNewsletter: false, contactId: "c1" }), cand("A@x.com", { source: "participants", hasNewsletter: true, participantId: "p1", firstName: "Ann" }), cand("b@x.com", { hasNewsletter: false })],
    new Map(),
    a,
  );
  assert.equal(recipients.length, 1);
  assert.equal(recipients[0].contactId, "c1");
  assert.equal(recipients[0].participantId, "p1");
  assert.equal(recipients[0].firstName, "Ann");
  assert.equal(excluded.duplicates, 1);
  assert.equal(excluded.noPermission, 1);
});

test("audience: announcement mode skips the permission check but not opt-outs", () => {
  const a = core.normalizeAudience({ requireNewsletter: false });
  const { recipients } = core.mergeAudience([cand("a@x.com", { hasNewsletter: false }), cand("b@x.com", { hasNewsletter: false })], new Map([["b@x.com", "opted_out"]]), a);
  assert.deepEqual(recipients.map((r) => r.email), ["a@x.com"]);
});

test("normalizeAudience cleans junk input", () => {
  const a = core.normalizeAudience({ sources: ["contacts", "evil"], tagsAny: [" TIFP ", "tifp", ""], requireNewsletter: "no" });
  assert.deepEqual(a.sources, ["contacts"]);
  assert.deepEqual(a.tagsAny, ["tifp"]);
  assert.equal(a.requireNewsletter, true);
});

test("render: fragment wrapped in shell, footer has unsubscribe + address, merge values escaped", () => {
  const out = core.renderCampaignEmail({
    subject: "Hi {{first_name|Friend}}", preheader: "Read this", html: "<p>Hello {{first_name|friend}}</p>",
    firstName: "<b>Al</b>", email: "al@x.com", unsubscribeUrl: "https://s/u?t=a&b", mailingAddress: "1 Main St", siteUrl: "https://s",
  });
  assert.equal(out.subject, "Hi <b>Al</b>");
  assert.match(out.html, /&lt;b&gt;Al&lt;\/b&gt;/);
  assert.match(out.html, /href="https:\/\/s\/u\?t=a&amp;b"/);
  assert.match(out.html, /1 Main St/);
  assert.match(out.html, /<body[^>]*><div style="display:none/);
  assert.match(out.text, /Unsubscribe: https:\/\/s\/u\?t=a&b/);
  const none = core.renderCampaignEmail({ subject: "S", html: "<p>{{first_name|there}}</p>", firstName: null, email: "e@x.com", unsubscribeUrl: "u", mailingAddress: null, siteUrl: "s" });
  assert.match(none.html, /<p>there<\/p>/);
});

test("render: a full document keeps its own layout and still gets the footer", () => {
  const out = core.renderCampaignEmail({ subject: "S", html: "<html><body class='x'><p>Mine</p></body></html>", firstName: null, email: "e@x.com", unsubscribeUrl: "https://u", mailingAddress: "Addr", siteUrl: "s" });
  assert.doesNotMatch(out.html, /mjg_black_white/);
  assert.match(out.html, /<p>Mine<\/p><table[\s\S]*Unsubscribe[\s\S]*Addr[\s\S]*<\/body>/);
});

test("schedule gate: needs test of current version, address, audience, sane time", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const base = { status: "draft", subject: "S", html: "<p>x</p>", testSentAt: "2026-12-10T11:00:00Z", contentUpdatedAt: "2026-12-10T10:00:00Z", mailingAddress: "A", eligible: 3, when: new Date("2026-12-11T12:00:00Z"), now };
  assert.deepEqual(core.scheduleProblems(base), []);
  assert.equal(core.scheduleProblems({ ...base, contentUpdatedAt: "2026-12-10T11:30:00Z" }).length, 1);
  assert.equal(core.scheduleProblems({ ...base, mailingAddress: " " }).length, 1);
  assert.equal(core.scheduleProblems({ ...base, eligible: 0 }).length, 1);
  assert.equal(core.scheduleProblems({ ...base, status: "sent" }).length, 1);
  assert.equal(core.scheduleProblems({ ...base, when: new Date("2026-12-01T00:00:00Z") }).length, 1);
});

test("stats count opens/clicks against delivered", () => {
  const r = (o) => ({ status: "sent", delivered_at: "t", opened_at: null, clicked_at: null, bounced_at: null, complained_at: null, unsubscribed_at: null, ...o });
  const s = core.campaignStats([r({ opened_at: "t", clicked_at: "t" }), r({ opened_at: "t" }), r({}), r({ delivered_at: null, bounced_at: "t" })]);
  assert.equal(s.sent, 4);
  assert.equal(s.delivered, 3);
  assert.equal(s.openRate, 66.7);
  assert.equal(s.clickRate, 33.3);
  assert.equal(s.bounced, 1);
});

test("svix signature: valid passes; tampered, stale or wrong secret fail", () => {
  const key = Buffer.from("supersecretkey123").toString("base64");
  const secret = `whsec_${key}`;
  const now = Date.parse("2026-12-10T12:00:00Z");
  const ts = String(now / 1000);
  const body = '{"type":"email.delivered"}';
  const sig = createHmac("sha256", Buffer.from(key, "base64")).update(`msg_1.${ts}.${body}`).digest("base64");
  const h = { id: "msg_1", timestamp: ts, signature: `v1,bogus v1,${sig}` };
  assert.equal(verifySvix(secret, h, body, now), true);
  assert.equal(verifySvix(secret, h, body + " ", now), false);
  assert.equal(verifySvix(secret, h, body, now + 10 * 60_000), false);
  assert.equal(verifySvix(`whsec_${Buffer.from("other").toString("base64")}`, h, body, now), false);
  assert.equal(verifySvix(secret, { ...h, signature: null }, body, now), false);
});

test("webhook events: hard bounce and complaint suppress; soft bounce doesn't", () => {
  assert.equal(recipientUpdate({ type: "email.bounced", data: { bounce: { type: "Permanent" } } }, "t").suppress, "bounce");
  assert.equal(recipientUpdate({ type: "email.bounced", data: { bounce: { type: "Transient" } } }, "t").suppress, undefined);
  assert.equal(recipientUpdate({ type: "email.complained" }, "t").suppress, "complaint");
  assert.equal(recipientUpdate({ type: "email.opened" }, "t").counter, "open_count");
  assert.equal(recipientUpdate({ type: "email.sent" }, "t"), null);
});

test("unsubscribe token carries the campaign id and resists tampering", () => {
  const t = signUnsubscribe("A@X.com", "newsletter", "0b9e2c1a-1111-4a2b-9c3d-123456789abc");
  assert.deepEqual(verifyUnsubscribe(t), { email: "a@x.com", scope: "newsletter", campaignId: "0b9e2c1a-1111-4a2b-9c3d-123456789abc" });
  assert.equal(verifyUnsubscribe(signUnsubscribe("a@x.com", "newsletter", "not-a-uuid")).campaignId, null);
  assert.equal(verifyUnsubscribe(signUnsubscribe("a@x.com", "newsletter")).campaignId, null);
  const [p, s] = t.split(".");
  assert.equal(verifyUnsubscribe(`${p}x.${s}`), null);
});

test("connector: scheduling, cancelling and settings changes need approval; test sends are capped", async () => {
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  for (const n of ["campaign_schedule", "campaign_cancel", "campaign_settings_update"]) assert.equal(byName[n]?.risk, "high", n);
  for (const n of ["campaign_list", "campaign_get", "campaign_preview", "campaign_settings_get"]) assert.equal(byName[n]?.risk, "read", n);
  for (const n of ["campaign_create", "campaign_update", "campaign_send_test"]) assert.equal(byName[n]?.risk, "write", n);
  const { capGroupFor } = await import("../../mcp/caps.ts");
  assert.equal(capGroupFor("campaign_send_test"), "email");
});

test("designed emails with their own unsubscribe link get only the postal address appended; merge fields for Join and preferences", async () => {
  const { renderCampaignEmail } = await import("./core.ts");
  const base = { subject: "Hi", html: "", firstName: "Ann", email: "a@example.com", unsubscribeUrl: "https://x.test/email/unsubscribe?t=abc", mailingAddress: "1 Main St", siteUrl: "https://x.test" };
  const own = renderCampaignEmail({ ...base, html: '<html><body><a href="{{unsubscribe_url}}">Unsubscribe</a> <a href="{{newsletter_confirm_url}}">Join</a> <a href="{{preferences_url}}">Prefs</a></body></html>', confirmUrl: "https://x.test/newsletter/confirm?t=tok" });
  assert.equal((own.html.match(/>Unsubscribe</g) || []).length, 1);
  assert.ok(own.html.includes("1 Main St"));
  assert.ok(own.html.includes("https://x.test/newsletter/confirm?t=tok"));
  assert.ok(own.html.includes("https://x.test/email/opt-out"));
  const plain = renderCampaignEmail({ ...base, html: "<p>Hello</p>" });
  assert.ok(plain.html.includes("Unsubscribe</a>"));
  assert.ok(plain.html.includes("1 Main St"));
});

test("campaign Join tokens carry the campaign id and last longer than web sign-ups", async () => {
  const { signNewsletterConfirm, verifyNewsletterConfirm, CAMPAIGN_CONFIRM_TTL_MS, CONFIRM_TTL_MS } = await import("../../newsletter/token.ts");
  const id = "b85ac25a-42d1-465a-bd0e-33e79d62c94a";
  const now = Date.now();
  const t = signNewsletterConfirm("A@Example.com", "Ann", now, { ttlMs: CAMPAIGN_CONFIRM_TTL_MS, campaignId: id });
  const claim = verifyNewsletterConfirm(t, now + CONFIRM_TTL_MS + 86_400_000);
  assert.equal(claim.campaignId, id);
  assert.equal(claim.email, "a@example.com");
  assert.equal(verifyNewsletterConfirm(signNewsletterConfirm("a@example.com", null, now), now).campaignId, null);
  assert.equal(verifyNewsletterConfirm(t, now + CAMPAIGN_CONFIRM_TTL_MS + 1), null);
});
