// npm run test:publishing
// Articles through the connector (drafts only without approval, signed previews)
// and image upload checks.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.MCP_OAUTH_SECRET ||= "test-secret-for-previews";
process.env.NEXT_PUBLIC_SITE_URL ||= "https://example.test";

const { sniffImage, decodeBase64Image } = await import("./media.ts");
const { blogPreviewUrl, verifyBlogPreview } = await import("../content/blog-publishing.ts");
const { livePostFilter } = await import("../content/blog.ts");
const { TOOLS } = await import("./index.ts");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("sniffImage recognises real image bytes, not names", () => {
  assert.deepEqual(sniffImage(PNG), { mime: "image/png", ext: ".png" });
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))?.mime, "image/jpeg");
  assert.equal(sniffImage(Buffer.from("GIF89a......")).mime, "image/gif");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")).mime, "image/webp");
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniffImage(Buffer.from("%PDF-1.7")), null);
});

test("decodeBase64Image accepts raw base64 and data URLs, rejects junk", () => {
  const b64 = PNG.toString("base64");
  assert.ok(decodeBase64Image(b64).equals(PNG));
  assert.ok(decodeBase64Image(`data:image/png;base64,${b64}`).equals(PNG));
  assert.ok(decodeBase64Image(b64.replace(/\+/g, "-").replace(/\//g, "_")).equals(PNG));
  assert.throws(() => decodeBase64Image("not base64 at all!"), /valid base64/);
  assert.throws(() => decodeBase64Image(""), /valid base64/);
});

test("blog preview links verify, and fail when tampered or expired", () => {
  const { url } = blogPreviewUrl("post-1", 2);
  const u = new URL(url);
  assert.match(u.pathname, /^\/resources\/preview\/post-1$/);
  const exp = Number(u.searchParams.get("exp"));
  const sig = u.searchParams.get("sig");
  assert.ok(verifyBlogPreview("post-1", exp, sig));
  assert.equal(verifyBlogPreview("post-2", exp, sig), false, "signature is bound to the post");
  assert.equal(verifyBlogPreview("post-1", exp + 1, sig), false, "expiry can't be extended");
  assert.equal(verifyBlogPreview("post-1", Date.now() - 1000, sig), false);
  assert.ok(Date.parse(blogPreviewUrl("x", 9999).expiresAt) <= Date.now() + 168 * 3_600_000 + 1000, "capped at 7 days");
});

test("live filter: published (no date or past date) and scheduled-and-due only", () => {
  const f = livePostFilter(new Date("2026-12-10T12:00:00Z"));
  assert.equal(f, "and(status.eq.published,publish_at.is.null),and(status.in.(published,scheduled),publish_at.lte.2026-12-10T12:00:00.000Z)");
});

test("registry: publishing tools need approval, drafts and uploads don't", () => {
  const risk = (n) => TOOLS.find((t) => t.name === n)?.risk;
  assert.equal(risk("blog_publish"), "high");
  assert.equal(risk("blog_update_live"), "high");
  assert.equal(risk("update_blog_post_status"), "high");
  assert.equal(risk("blog_preview_link"), "read");
  assert.equal(risk("blog_verify_scheduled"), "read");
  assert.equal(risk("media_upload_image"), "write");
  assert.equal(risk("create_blog_post"), "write");
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length, "tool names are unique");
});

test("create_blog_post / update_blog_post can't make anything public through the connector", async () => {
  const ctx = { actorId: "00000000-0000-0000-0000-000000000000", actorEmail: "t@example.test", role: "super_admin", via: "mcp" };
  const create = TOOLS.find((t) => t.name === "create_blog_post");
  const update = TOOLS.find((t) => t.name === "update_blog_post");
  await assert.rejects(create.run({ title: "x", contentHtml: "<p>x</p>", status: "published" }, ctx), /blog_publish/);
  await assert.rejects(create.run({ title: "x", contentHtml: "<p>x</p>", status: "scheduled", publishAt: "2027-01-01T00:00:00Z" }, ctx), /blog_publish/);
  await assert.rejects(create.run({ title: "x", contentHtml: "<p>x</p>", publishAt: "2027-01-01T00:00:00Z" }, ctx), /blog_publish/);
  await assert.rejects(update.run({ id: "p", status: "published" }, ctx), /blog_publish/);
  await assert.rejects(update.run({ id: "p", publishAt: "2027-01-01T00:00:00Z" }, ctx), /blog_publish/);
  assert.match(create.description, /drafts only/);
  assert.doesNotMatch(create.description, /set status 'published' to publish now/);
});
