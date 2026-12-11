// npm run test:publishing — marketing reports: article slugs and joins, inquiry
// grouping, campaign totals, weekly buckets, custom windows, tool registration.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-service-role";
const { articleSlug, mergeArticles, summarizeInquiries, campaignTotals, weeklyCounts } = await import("./marketing-core.ts");
const { windowBetween } = await import("./queries.ts");
const { TOOLS } = await import("../tools/index.ts");
const { REPORTS } = await import("../dashboard/reports.ts");

test("article slugs: one segment under /resources/, trailing slash folded, preview and index ignored", () => {
  assert.equal(articleSlug("/resources/my-post"), "my-post");
  assert.equal(articleSlug("/resources/My-Post/"), "my-post");
  assert.equal(articleSlug("/resources/caf%C3%A9"), "café");
  assert.equal(articleSlug("/resources/"), null);
  assert.equal(articleSlug("/resources"), null);
  assert.equal(articleSlug("/resources/preview/123"), null);
  assert.equal(articleSlug("/resources/preview"), null);
  assert.equal(articleSlug("/speaking"), null);
});

test("mergeArticles joins titles by slug, folds variants, keeps orphan views, sorts by views", () => {
  const posts = [
    { id: "p1", slug: "first", title: "First", status: "published", publish_at: "2026-12-01T00:00:00Z", deployed_at: null },
    { id: "p2", slug: "second", title: "Second", status: "published", publish_at: null, deployed_at: "2026-11-01T00:00:00Z" },
  ];
  const rows = mergeArticles(
    [
      { path: "/resources/first", pageviews: 5, visitors: 4, sessions: 4, entries: 2 },
      { path: "/resources/First", pageviews: 3, visitors: 2, sessions: 2, entries: 1 },
      { path: "/resources/second", pageviews: 10, visitors: 7, sessions: 8, entries: 6 },
      { path: "/resources/gone", pageviews: 1, visitors: 1, sessions: 1, entries: 0 },
      { path: "/resources/preview/x", pageviews: 50, visitors: 1, sessions: 1, entries: 0 },
    ],
    posts,
  );
  assert.deepEqual(rows.map((r) => [r.slug, r.pageviews]), [["second", 10], ["first", 8], ["gone", 1]]);
  const first = rows.find((r) => r.slug === "first");
  assert.equal(first.title, "First");
  assert.equal(first.entries, 3);
  assert.equal(first.visitors, 4);
  assert.equal(first.publishedAt, "2026-12-01T00:00:00Z");
  assert.equal(rows.find((r) => r.slug === "second").publishedAt, "2026-11-01T00:00:00Z");
  assert.equal(rows.find((r) => r.slug === "gone").postId, null);
});

test("inquiries: grouped by form type, check-in records excluded, church speaking counted", () => {
  const s = summarizeInquiries([
    { form_type: "contact" },
    { form_type: "contact" },
    { form_type: "created_for_more_check_in" },
    { form_type: "speaking_inquiry", payload: { invitation_type: "church", invitation_type_label: "Church or Ministry Speaking" } },
    { form_type: "speaking_inquiry", payload: { invitation_type: "podcast", invitation_type_label: "Podcast Interview" } },
    { form_type: "speaking_inquiry", payload: { invitation_type: "church", invitation_type_label: "Church or Ministry Speaking" } },
  ]);
  assert.equal(s.total, 5);
  assert.equal(s.churchSpeaking, 2);
  assert.deepEqual(s.byType.map((t) => [t.type, t.count]), [["speaking_inquiry", 3], ["contact", 2]]);
  assert.equal(s.byType[1].label, "Contact form");
  assert.deepEqual(s.speakingByType[0], { label: "Church or Ministry Speaking", count: 2 });
});

test("campaign totals: rates use delivered when known, otherwise sent", () => {
  const base = { recipients: 100, sent: 100, delivered: 0, opened: 25, clicked: 5, bounced: 2, complained: 0, unsubscribed: 1 };
  assert.equal(campaignTotals([base]).openRate, 25);
  const t = campaignTotals([{ ...base, delivered: 50 }, { ...base, delivered: 50 }]);
  assert.equal(t.campaigns, 2);
  assert.equal(t.sent, 200);
  assert.equal(t.openRate, 50);
  assert.equal(t.bounceRate, 2);
  assert.equal(campaignTotals([]).openRate, 0);
});

test("weekly buckets start on Monday and only count timestamps inside the window", () => {
  const weeks = weeklyCounts(
    ["2026-12-02T10:00:00Z", "2026-12-08T10:00:00Z", "2026-12-09T10:00:00Z", "2026-11-20T00:00:00Z", "bad"],
    "2026-12-01T00:00:00Z",
    "2026-12-10T00:00:00Z",
  );
  assert.deepEqual(weeks, [
    { week: "2026-11-30", count: 1 },
    { week: "2026-12-07", count: 2 },
  ]);
});

test("custom windows compare with the same length just before", () => {
  const w = windowBetween("2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z");
  assert.equal(w.days, 7);
  assert.equal(w.prevSince, "2026-11-24T00:00:00.000Z");
  assert.throws(() => windowBetween("2026-12-08", "2026-12-01"), /after since/);
  assert.throws(() => windowBetween("nope"), /ISO/);
});

test("analytics_summary is a read-only super-admin tool; reports_run offers the marketing reports", () => {
  const tool = TOOLS.find((t) => t.name === "analytics_summary");
  assert.ok(tool, "analytics_summary registered");
  assert.equal(tool.risk, "read");
  assert.equal(tool.minRole, "super_admin");
  for (const r of ["articles", "subscribers", "campaigns", "inquiries"]) assert.ok(REPORTS.includes(r), r);
  const run = TOOLS.find((t) => t.name === "reports_run");
  assert.ok(run.inputSchema.properties.report.enum.includes("campaigns"));
});
