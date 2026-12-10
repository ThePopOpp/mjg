import { createHmac, timingSafeEqual } from "node:crypto";
import { publicSiteUrl } from "@/lib/public-site/static-pages";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// Scheduled publishing, on-time checks and draft previews for blog articles.
//
// A scheduled post is visible to the public as soon as its publish_at passes
// (see livePostFilter in ./blog), so it goes live on time even if a run of the
// publish-due job is missed. publishDuePosts() then flips it to "published" and
// stamps deployed_at, which is the record verifyScheduledPosts() reads.

/** Scheduled posts whose time has come: mark them published and record when. */
export async function publishDuePosts(now: Date = new Date()) {
  const db = createSupabaseAdminClient();
  const nowIso = now.toISOString();
  const { data, error } = await db
    .from("blog_posts")
    .update({ status: "published", deployed_at: nowIso, updated_at: nowIso })
    .eq("status", "scheduled")
    .not("publish_at", "is", null)
    .lte("publish_at", nowIso)
    .select("id, title, slug, publish_at, deployed_at");
  if (error) throw error;
  return (data ?? []).map((p) => ({
    id: p.id as string,
    title: p.title as string,
    url: postUrl(p.slug as string),
    publishAt: p.publish_at as string,
    flippedAt: p.deployed_at as string,
  }));
}

export function postUrl(slug: string) {
  return `${publicSiteUrl()}/resources/${slug}`;
}

type CheckRow = {
  id: string;
  title: string;
  url: string;
  status: string;
  publishAt: string | null;
  state: "upcoming" | "live" | "late" | "missing_date" | "not_reachable";
  note: string;
  httpStatus?: number;
};

/**
 * Checks scheduled posts and posts published in the last `days`:
 *  - upcoming: scheduled for the future;
 *  - live: due, and the public page answers 200;
 *  - late: due but still "scheduled" more than 15 minutes later (the job isn't running);
 *  - missing_date: "scheduled" with no date, so it will never go live;
 *  - not_reachable: due, but the public page didn't answer 200.
 */
export async function verifyScheduledPosts(opts: { days?: number; checkUrls?: boolean } = {}) {
  const db = createSupabaseAdminClient();
  const now = Date.now();
  const since = new Date(now - (opts.days ?? 7) * 86_400_000).toISOString();
  const { data, error } = await db
    .from("blog_posts")
    .select("id, title, slug, status, publish_at, deployed_at")
    .or(`status.eq.scheduled,and(status.eq.published,publish_at.gte.${since}),and(status.eq.published,deployed_at.gte.${since})`)
    .order("publish_at", { ascending: true, nullsFirst: true })
    .limit(100);
  if (error) throw error;

  const rows: CheckRow[] = [];
  for (const p of data ?? []) {
    const url = postUrl(p.slug);
    const due = p.publish_at ? Date.parse(p.publish_at) : null;
    const base = { id: p.id, title: p.title, url, status: p.status, publishAt: p.publish_at };
    if (p.status === "scheduled" && due === null) {
      rows.push({ ...base, state: "missing_date", note: "Scheduled with no publish date, so it will never go live. Set publishAt." });
      continue;
    }
    if (due !== null && due > now) {
      rows.push({ ...base, state: "upcoming", note: `Goes live ${new Date(due).toISOString()}.` });
      continue;
    }
    let httpStatus: number | undefined;
    if (opts.checkUrls !== false) {
      httpStatus = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8000) })
        .then((r) => r.status)
        .catch(() => 0);
    }
    if (httpStatus !== undefined && httpStatus !== 200) {
      rows.push({ ...base, state: "not_reachable", httpStatus, note: `Due, but the public page answered ${httpStatus || "no response"}.` });
      continue;
    }
    const lateMinutes = due !== null ? Math.round((now - due) / 60_000) : 0;
    if (p.status === "scheduled" && lateMinutes > 15) {
      rows.push({
        ...base, state: "late", httpStatus,
        note: `Visible to the public, but still marked scheduled ${lateMinutes} min after its time: the publish-due job isn't running.`,
      });
      continue;
    }
    rows.push({
      ...base, state: "live", httpStatus,
      note: p.deployed_at ? `Live; marked published at ${p.deployed_at}.` : "Live.",
    });
  }
  const count = (s: CheckRow["state"]) => rows.filter((r) => r.state === s).length;
  return {
    checkedAt: new Date(now).toISOString(),
    summary: { upcoming: count("upcoming"), live: count("live"), late: count("late"), missingDate: count("missing_date"), notReachable: count("not_reachable") },
    ok: count("late") + count("missing_date") + count("not_reachable") === 0,
    posts: rows,
  };
}

// ── Draft previews ───────────────────────────────────────────────────────────
// A signed link that renders the full branded article (any status) for whoever
// holds it, until it expires. Never indexed.

const MAX_HOURS = 168;

function secret(): string {
  const value = process.env.MCP_OAUTH_SECRET || process.env.SUPABASE_JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!value) throw new Error("Preview signing secret is not configured.");
  return value;
}

function sign(id: string, exp: number) {
  return createHmac("sha256", secret()).update(`blog-preview\n${id}\n${exp}`).digest("base64url");
}

export function blogPreviewUrl(id: string, hours = 24): { url: string; expiresAt: string } {
  const h = Math.min(MAX_HOURS, Math.max(1, Math.round(hours)));
  const exp = Date.now() + h * 3_600_000;
  const qs = new URLSearchParams({ exp: String(exp), sig: sign(id, exp) });
  return { url: `${publicSiteUrl()}/resources/preview/${encodeURIComponent(id)}?${qs}`, expiresAt: new Date(exp).toISOString() };
}

export function verifyBlogPreview(id: string, exp: number, sig: string): boolean {
  if (!id || !Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const expected = Buffer.from(sign(id, exp));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
