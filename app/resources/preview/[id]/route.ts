import { getBlogPostById } from "@/lib/content/blog";
import { verifyBlogPreview } from "@/lib/content/blog-publishing";
import { renderPost } from "@/lib/content/blog-render";

export const dynamic = "force-dynamic";

// Signed draft preview of an article in any status (blog_preview_link issues the
// link). Rendered with the live article template; never indexed or cached.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };

  if (!verifyBlogPreview(id, exp, sig)) {
    return new Response("<!doctype html><title>Preview expired</title><p style=\"font-family:sans-serif;padding:2rem\">This preview link has expired or isn't valid. Ask for a new one.</p>", { status: 403, headers });
  }
  const post = await getBlogPostById(id).catch(() => null);
  if (!post || post.status === "deleted") {
    return new Response("<!doctype html><title>Not found</title><p style=\"font-family:sans-serif;padding:2rem\">This article no longer exists.</p>", { status: 404, headers });
  }
  return new Response(renderPost(post, { preview: { expiresAt: new Date(exp).toISOString(), status: post.status } }), { headers });
}
