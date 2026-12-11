import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { statsFor } from "@/lib/email/campaigns/server";
import { ARTICLE_PREFIX, campaignTotals, mergeArticles, summarizeInquiries, weeklyCounts, type PathRow, type PostRow } from "@/lib/analytics/marketing-core";
import type { Kpi, Window } from "@/lib/analytics/queries";

// Marketing reports: article readership, newsletter growth, campaign performance and
// inquiries. Read by /dashboard/analytics → Marketing and the connector's
// analytics_summary / reports_run tools. Aggregates only — no names or addresses.

const db = () => createSupabaseAdminClient();
const n = (v: unknown) => Number(v ?? 0) || 0;

async function headCount(table: string, apply: (q: any) => any): Promise<number> {
  const { count, error } = await apply(db().from(table).select("*", { count: "exact", head: true }));
  if (error) throw new Error(`${table}: ${error.message}`);
  return count ?? 0;
}

const between = (column: string, since: string, until: string) => (q: any) => q.gte(column, since).lt(column, until);

async function kpi(fn: (since: string, until: string) => Promise<number>, w: Window): Promise<Kpi> {
  const [current, previous] = await Promise.all([fn(w.since, w.until), fn(w.prevSince, w.since)]);
  return { current, previous };
}

async function articleViews(since: string, until: string): Promise<PathRow[]> {
  const { data, error } = await db().rpc("analytics_prefix_breakdown", { p_since: since, p_until: until, p_prefix: ARTICLE_PREFIX, p_limit: 500 });
  if (error) throw new Error(`analytics_prefix_breakdown: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    path: String(r.path),
    pageviews: n(r.pageviews),
    visitors: n(r.visitors),
    sessions: n(r.sessions),
    entries: n(r.entries),
  }));
}

export async function getArticleReport(w: Window, limit = 25) {
  const [paths, prevPaths, postsRes] = await Promise.all([
    articleViews(w.since, w.until),
    articleViews(w.prevSince, w.since),
    db().from("blog_posts").select("id, slug, title, status, publish_at, deployed_at").neq("status", "deleted").is("deleted_at", null),
  ]);
  if (postsRes.error) throw new Error(`blog_posts: ${postsRes.error.message}`);
  const posts = (postsRes.data ?? []) as PostRow[];
  const articles = mergeArticles(paths, posts);
  const prev = mergeArticles(prevPaths, posts);
  const sum = (rows: { pageviews: number }[]) => rows.reduce((s, r) => s + r.pageviews, 0);
  const inWindow = (iso: string | null) => Boolean(iso) && iso! >= w.since && iso! < w.until;
  const published = posts.filter((p) => p.status === "published" && inWindow(p.publish_at ?? p.deployed_at));
  return {
    views: { current: sum(articles), previous: sum(prev) } as Kpi,
    visitsStarted: articles.reduce((s, r) => s + r.entries, 0),
    publishedInPeriod: published.length,
    publishedPosts: published.map((p) => ({ title: p.title, slug: p.slug, publishedAt: p.publish_at ?? p.deployed_at })),
    liveArticles: posts.filter((p) => p.status === "published").length,
    top: articles.slice(0, limit),
  };
}

export async function getSubscriberReport(w: Window) {
  const statuses = ["subscribed", "pending", "unsubscribed", "none"] as const;
  const live = (q: any) => q.is("deleted_at", null);
  const [counts, confirmed, unsubscribed, confirmations, suppressions] = await Promise.all([
    Promise.all(statuses.map((s) => headCount("contacts", (q) => live(q).eq("newsletter_status", s)))),
    kpi((a, b) => headCount("consent_events", (q) => between("created_at", a, b)(q).eq("channel", "email").eq("event_type", "opt_in").eq("form_type", "newsletter")), w),
    kpi((a, b) => headCount("contacts", (q) => between("newsletter_status_at", a, b)(live(q)).eq("newsletter_status", "unsubscribed")), w),
    db().from("consent_events").select("created_at").eq("channel", "email").eq("event_type", "opt_in").eq("form_type", "newsletter").gte("created_at", w.since).lt("created_at", w.until).limit(10000),
    db().from("email_suppressions").select("reason").gte("created_at", w.since).lt("created_at", w.until).limit(10000),
  ]);
  if (confirmations.error) throw new Error(`consent_events: ${confirmations.error.message}`);
  if (suppressions.error) throw new Error(`email_suppressions: ${suppressions.error.message}`);
  const byReason: Record<string, number> = {};
  for (const r of suppressions.data ?? []) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
  return {
    current: Object.fromEntries(statuses.map((s, i) => [s, counts[i]])) as Record<(typeof statuses)[number], number>,
    confirmed,
    unsubscribed,
    net: confirmed.current - unsubscribed.current,
    newSuppressions: byReason,
    weekly: weeklyCounts((confirmations.data ?? []).map((r) => r.created_at), w.since, w.until),
  };
}

export async function getCampaignReport(w: Window) {
  const { data, error } = await db()
    .from("email_campaigns")
    .select("id, name, subject, status, send_started_at, send_finished_at")
    .is("deleted_at", null)
    .gte("send_started_at", w.since)
    .lt("send_started_at", w.until)
    .order("send_started_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(`email_campaigns: ${error.message}`);
  const list = data ?? [];
  const stats = await statsFor(list.map((c) => c.id));
  const rows = list.map((c) => {
    const s = stats.get(c.id);
    return {
      id: c.id,
      name: c.name,
      subject: c.subject,
      status: c.status,
      sentAt: c.send_started_at,
      finishedAt: c.send_finished_at,
      recipients: s?.recipients ?? 0,
      sent: s?.sent ?? 0,
      delivered: s?.delivered ?? 0,
      opened: s?.opened ?? 0,
      clicked: s?.clicked ?? 0,
      bounced: s?.bounced ?? 0,
      complained: s?.complained ?? 0,
      unsubscribed: s?.unsubscribed ?? 0,
      openRate: s?.openRate ?? 0,
      clickRate: s?.clickRate ?? 0,
      confirmedSubscriptions: s?.confirmed ?? 0,
      checkInsAfter: s?.checkIns ?? 0,
    };
  });
  const [scheduled, drafts] = await Promise.all([
    headCount("email_campaigns", (q) => q.is("deleted_at", null).eq("status", "scheduled")),
    headCount("email_campaigns", (q) => q.is("deleted_at", null).eq("status", "draft")),
  ]);
  const totals = campaignTotals(rows);
  return {
    totals: { ...totals, confirmedSubscriptions: rows.reduce((a, r) => a + r.confirmedSubscriptions, 0), checkInsAfter: rows.reduce((a, r) => a + r.checkInsAfter, 0) },
    campaigns: rows,
    scheduled,
    drafts,
  };
}

export async function getInquiryReport(w: Window) {
  const forms = (since: string, until: string) =>
    db().from("form_submissions").select("form_type, payload").gte("created_at", since).lt("created_at", until).limit(10000);
  const [cur, prev, churchAdmins, facilitators] = await Promise.all([
    forms(w.since, w.until),
    forms(w.prevSince, w.since),
    kpi((a, b) => headCount("church_admin_applications", between("created_at", a, b)), w),
    kpi((a, b) => headCount("facilitator_applications", between("created_at", a, b)), w),
  ]);
  if (cur.error) throw new Error(`form_submissions: ${cur.error.message}`);
  if (prev.error) throw new Error(`form_submissions: ${prev.error.message}`);
  const now = summarizeInquiries(cur.data ?? []);
  const before = summarizeInquiries(prev.data ?? []);
  return {
    total: { current: now.total, previous: before.total } as Kpi,
    churchSpeaking: { current: now.churchSpeaking, previous: before.churchSpeaking } as Kpi,
    byType: now.byType,
    speakingByType: now.speakingByType,
    churchAdminApplications: churchAdmins,
    facilitatorApplications: facilitators,
  };
}

export const MARKETING_SECTIONS = ["articles", "subscribers", "campaigns", "inquiries"] as const;
export type MarketingSection = (typeof MARKETING_SECTIONS)[number];

/** Every marketing report for one window; a failing section reports its error instead of failing the rest. */
export async function getMarketing(w: Window, sections: readonly MarketingSection[] = MARKETING_SECTIONS) {
  const want = new Set(sections);
  const safe = async <T,>(on: boolean, fn: () => Promise<T>) => {
    if (!on) return undefined;
    try {
      return await fn();
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };
  const [articles, subscribers, campaigns, inquiries] = await Promise.all([
    safe(want.has("articles"), () => getArticleReport(w)),
    safe(want.has("subscribers"), () => getSubscriberReport(w)),
    safe(want.has("campaigns"), () => getCampaignReport(w)),
    safe(want.has("inquiries"), () => getInquiryReport(w)),
  ]);
  return { articles, subscribers, campaigns, inquiries };
}
