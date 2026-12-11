// Pure helpers for the marketing reports (lib/analytics/marketing.ts). No I/O, so the
// tests in lib/analytics/marketing.test.mjs can run them directly.

export const ARTICLE_PREFIX = "/resources/";

/** "/resources/my-post/" → "my-post"; anything that isn't a single article segment → null. */
export function articleSlug(path: string): string | null {
  if (!path.startsWith(ARTICLE_PREFIX)) return null;
  const rest = path.slice(ARTICLE_PREFIX.length).replace(/\/+$/, "");
  if (!rest || rest.includes("/") || rest === "preview") return null;
  try {
    return decodeURIComponent(rest).toLowerCase();
  } catch {
    return rest.toLowerCase();
  }
}

export type PathRow = { path: string; pageviews: number; visitors: number; sessions: number; entries: number };
export type PostRow = { id: string; slug: string; title: string; status: string; publish_at: string | null; deployed_at: string | null };
export type ArticleRow = {
  slug: string;
  title: string;
  postId: string | null;
  status: string | null;
  publishedAt: string | null;
  pageviews: number;
  visitors: number;
  entries: number;
};

/** Joins page-view rows to blog posts by slug. Views of slugs with no post (deleted, old URLs) are kept, untitled. */
export function mergeArticles(paths: PathRow[], posts: PostRow[]): ArticleRow[] {
  const bySlug = new Map(posts.map((p) => [p.slug.toLowerCase(), p]));
  const acc = new Map<string, ArticleRow>();
  for (const r of paths) {
    const slug = articleSlug(r.path);
    if (!slug) continue;
    const post = bySlug.get(slug);
    const row = acc.get(slug) ?? {
      slug,
      title: post?.title ?? `/resources/${slug}`,
      postId: post?.id ?? null,
      status: post?.status ?? null,
      publishedAt: post ? post.publish_at ?? post.deployed_at : null,
      pageviews: 0,
      visitors: 0,
      entries: 0,
    };
    row.pageviews += r.pageviews;
    // Visitors per path can't be summed exactly across case/encoding variants; the max is a safe floor.
    row.visitors = Math.max(row.visitors, r.visitors);
    row.entries += r.entries;
    acc.set(slug, row);
  }
  return [...acc.values()].sort((a, b) => b.pageviews - a.pageviews || a.slug.localeCompare(b.slug));
}

export const INQUIRY_LABELS: Record<string, string> = {
  contact: "Contact form",
  speaking_inquiry: "Speaking inquiry",
  newsletter: "Newsletter form (old sign-up)",
  join_the_journey: "Join the journey",
};

/** Form types that are records of something else, not an inquiry. */
export const NOT_INQUIRIES = new Set(["created_for_more_check_in"]);

export type FormRow = { form_type: string; payload?: Record<string, unknown> | null };

/** Counts form submissions by type, and speaking inquiries by invitation type (church = pastor/church inquiries). */
export function summarizeInquiries(rows: FormRow[]) {
  const byType = new Map<string, number>();
  const speaking = new Map<string, number>();
  let church = 0;
  for (const r of rows) {
    if (NOT_INQUIRIES.has(r.form_type)) continue;
    byType.set(r.form_type, (byType.get(r.form_type) ?? 0) + 1);
    if (r.form_type === "speaking_inquiry") {
      const id = String(r.payload?.invitation_type ?? "other");
      const label = String(r.payload?.invitation_type_label ?? id);
      speaking.set(label, (speaking.get(label) ?? 0) + 1);
      if (id === "church") church += 1;
    }
  }
  const sortDesc = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    total: [...byType.values()].reduce((s, v) => s + v, 0),
    churchSpeaking: church,
    byType: sortDesc(byType).map(([type, count]) => ({ type, label: INQUIRY_LABELS[type] ?? type.replace(/_/g, " "), count })),
    speakingByType: sortDesc(speaking).map(([label, count]) => ({ label, count })),
  };
}

export type CampaignStatsLike = {
  recipients: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
};

const pct = (x: number, of: number) => (of ? Math.round((x / of) * 1000) / 10 : 0);

/** Totals across campaigns; rates use delivered when the webhook reports it, otherwise sent. */
export function campaignTotals(list: CampaignStatsLike[]) {
  const t = { campaigns: list.length, recipients: 0, sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, unsubscribed: 0 };
  for (const s of list) {
    t.recipients += s.recipients;
    t.sent += s.sent;
    t.delivered += s.delivered;
    t.opened += s.opened;
    t.clicked += s.clicked;
    t.bounced += s.bounced;
    t.complained += s.complained;
    t.unsubscribed += s.unsubscribed;
  }
  const base = t.delivered || t.sent;
  return { ...t, openRate: pct(t.opened, base), clickRate: pct(t.clicked, base), bounceRate: pct(t.bounced, t.sent), unsubscribeRate: pct(t.unsubscribed, base) };
}

/** Weekly buckets (Monday start, UTC) of timestamps within [since, until). */
export function weeklyCounts(timestamps: string[], since: string, until: string) {
  const start = new Date(since);
  const monday = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const end = Date.parse(until);
  const weeks: { week: string; count: number }[] = [];
  for (let d = monday.getTime(); d < end; d += 7 * 86_400_000) weeks.push({ week: new Date(d).toISOString().slice(0, 10), count: 0 });
  for (const ts of timestamps) {
    const t = Date.parse(ts);
    if (Number.isNaN(t) || t < Date.parse(since) || t >= end) continue;
    const i = Math.floor((t - monday.getTime()) / (7 * 86_400_000));
    if (weeks[i]) weeks[i].count += 1;
  }
  return weeks;
}
