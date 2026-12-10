import { AGENT_TOOLS } from "@/lib/ai-agent/tools";
import { getBlogPostById } from "@/lib/content/blog";
import { blogPreviewUrl, postUrl, verifyScheduledPosts } from "@/lib/content/blog-publishing";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { ToolDef } from "./types";

// Article publishing through the connector. Drafts are made and edited with
// create_blog_post / update_blog_post (which, through the connector, can't make
// anything public). Going live, scheduling and editing a live article are the
// high-risk tools below: they return a preview and run only after mjg_confirm.

async function loadPost(id: string) {
  const post: any = await getBlogPostById(String(id));
  if (!post || post.status === "deleted") throw new Error("Blog post not found.");
  return post;
}

function words(html: string | null | undefined) {
  return String(html ?? "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
}

function parseWhen(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new Error(`publishAt "${value}" isn't a valid date. Use ISO 8601, e.g. 2026-12-15T13:00:00-07:00.`);
  return d;
}

const previewLink: ToolDef = {
  name: "blog_preview_link",
  title: "Article preview link",
  description:
    "A private link that shows the full branded article exactly as readers will see it, in any status (draft, scheduled, hidden). Valid 24 hours by default (max 168). Never indexed. Share it for approval before publishing.",
  domain: "blog",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: "Blog post id." }, hours: { type: "number", description: "How long the link works (1–168, default 24)." } },
    required: ["id"],
  },
  risk: "read",
  minRole: "super_admin",
  run: async (args: { id: string; hours?: number }) => {
    const post = await loadPost(args.id);
    const { url, expiresAt } = blogPreviewUrl(post.id, args.hours ?? 24);
    return { id: post.id, title: post.title, status: post.status, previewUrl: url, expiresAt, liveUrl: postUrl(post.slug) };
  },
};

const publish: ToolDef = {
  name: "blog_publish",
  title: "Publish or schedule an article",
  description:
    "Makes an article public now, or schedules it (pass publishAt in the future, ISO 8601 with a time zone). Needs approval: returns a preview with a preview link first. Afterwards use blog_verify_scheduled to confirm it went live.",
  domain: "blog",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Blog post id." },
      publishAt: { type: "string", description: "When to go live (ISO 8601). Omit to publish now." },
    },
    required: ["id"],
  },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string; publishAt?: string }) => (a.publishAt ? `Schedule article ${a.id} to go live ${a.publishAt}` : `Publish article ${a.id} now, public to everyone`),
  preview: async (args: { id: string; publishAt?: string }) => {
    const post = await loadPost(args.id);
    const when = parseWhen(args.publishAt);
    const scheduled = when !== null && when.getTime() > Date.now();
    return {
      action: scheduled ? `Schedule for ${when!.toISOString()}` : "Publish now",
      title: post.title,
      currentStatus: post.status,
      url: postUrl(post.slug),
      excerpt: post.excerpt,
      featuredImageUrl: post.featured_image_url,
      wordCount: words(post.content_html),
      previewUrl: blogPreviewUrl(post.id, 24).url,
      warnings: [
        ...(post.featured_image_url ? [] : ["No featured image."]),
        ...(post.excerpt ? [] : ["No excerpt."]),
        ...(post.status === "published" ? ["Already published; this only changes its date."] : []),
      ],
    };
  },
  run: async (args: { id: string; publishAt?: string }, ctx) => {
    const post = await loadPost(args.id);
    const when = parseWhen(args.publishAt);
    const now = new Date();
    const scheduled = when !== null && when.getTime() > now.getTime();
    const db = createSupabaseAdminClient();
    const { data, error } = await db
      .from("blog_posts")
      .update(
        scheduled
          ? { status: "scheduled", publish_at: when!.toISOString(), deployed_at: null, hidden_at: null, archived_at: null, updated_by: ctx.actorId, updated_at: now.toISOString() }
          : { status: "published", publish_at: (when ?? now).toISOString(), deployed_at: now.toISOString(), hidden_at: null, archived_at: null, updated_by: ctx.actorId, updated_at: now.toISOString() },
      )
      .eq("id", post.id)
      .select("id, title, slug, status, publish_at")
      .single();
    if (error) throw error;
    return {
      id: data.id, title: data.title, status: data.status, publishAt: data.publish_at, url: postUrl(data.slug),
      next: scheduled ? "Scheduled. After its time, run blog_verify_scheduled to confirm it went live." : "Live now.",
    };
  },
};

const updateLive: ToolDef = {
  name: "blog_update_live",
  title: "Edit a live article",
  description:
    "Edits an article that's already published or scheduled. Pass only the fields to change. Needs approval, because readers see the change at once. For drafts use update_blog_post.",
  domain: "blog",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      title: { type: "string" },
      contentHtml: { type: "string", description: "New HTML body. Don't put the cover image here." },
      excerpt: { type: "string" },
      category: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      featuredImageUrl: { type: "string" },
      videoUrl: { type: "string" },
    },
    required: ["id"],
  },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: Record<string, unknown>) => `Edit live article ${a.id}: ${Object.keys(a).filter((k) => k !== "id").join(", ") || "no fields"}`,
  preview: async (args: Record<string, any>) => {
    const post = await loadPost(args.id);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const short = (v: unknown) => (typeof v === "string" && v.length > 160 ? `${v.slice(0, 160)}…` : v);
    if (args.title !== undefined) changes.title = { from: post.title, to: args.title };
    if (args.excerpt !== undefined) changes.excerpt = { from: short(post.excerpt), to: short(args.excerpt) };
    if (args.featuredImageUrl !== undefined) changes.featuredImageUrl = { from: post.featured_image_url, to: args.featuredImageUrl };
    if (args.contentHtml !== undefined) changes.body = { from: `${words(post.content_html)} words`, to: `${words(args.contentHtml)} words` };
    for (const k of ["category", "tags", "videoUrl"]) if (args[k] !== undefined) changes[k] = { from: "(current)", to: args[k] };
    return { title: post.title, status: post.status, url: postUrl(post.slug), changes, note: "The preview link shows the article before these changes." , previewUrl: blogPreviewUrl(post.id, 24).url };
  },
  run: async (args: Record<string, any>, ctx) => {
    const post = await loadPost(args.id);
    if (post.status !== "published" && post.status !== "scheduled") throw new Error(`This article is ${post.status}, not live. Use update_blog_post for drafts.`);
    const tool = AGENT_TOOLS.find((t) => t.name === "update_blog_post");
    if (!tool) throw new Error("update_blog_post is unavailable.");
    const { status: _s, publishAt: _p, ...fields } = args;
    return tool.execute(fields, { actorId: ctx.actorId, actorEmail: ctx.actorEmail });
  },
};

const verify: ToolDef = {
  name: "blog_verify_scheduled",
  title: "Check scheduled articles went live",
  description:
    "Checks every scheduled article and those published in the last N days (default 7): upcoming, live (public page answers 200), late (the publish job isn't running), missing a date, or not reachable. ok=false means something needs attention.",
  domain: "blog",
  inputSchema: {
    type: "object",
    properties: { days: { type: "number", description: "Look back this many days (default 7)." } },
  },
  risk: "read",
  minRole: "super_admin",
  run: async (args: { days?: number }) => verifyScheduledPosts({ days: Math.min(90, Math.max(1, Number(args.days) || 7)) }),
};

export const BLOG_TOOLS: ToolDef[] = [previewLink, publish, updateLive, verify];
