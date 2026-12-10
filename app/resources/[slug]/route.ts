import { notFound } from "next/navigation";
import { getPublishedPostBySlug } from "@/lib/content/blog";
import { renderPost } from "@/lib/content/blog-render";

export async function GET(_request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  const post = await getPublishedPostBySlug(slug);
  if (!post) notFound();

  return new Response(renderPost(post as any), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
