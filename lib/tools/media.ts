import { randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isPrivateAddress } from "./prospect";
import type { ToolDef } from "./types";

// Image upload through the connector: ChatGPT (or Claude) sends an approved
// image as base64 or a public https link, it's stored in the media library's
// public bucket, and the tool returns the URL to use as an article's featured
// image or inside an email.
//
// Images only (PNG, JPEG, WebP, GIF), checked by their actual bytes rather than
// the name. SVG is refused: it can carry scripts, and the bucket is public.

const BUCKET = "media-assets";
const MAX_BYTES = 15 * 1024 * 1024;

const SNIFF: Array<{ mime: string; ext: string; test: (b: Buffer) => boolean }> = [
  { mime: "image/png", ext: ".png", test: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 },
  { mime: "image/jpeg", ext: ".jpg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/gif", ext: ".gif", test: (b) => b.length > 6 && b.subarray(0, 4).toString("ascii") === "GIF8" },
  { mime: "image/webp", ext: ".webp", test: (b) => b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP" },
];

/** Which supported image the bytes are, or null. Exported for tests. */
export function sniffImage(bytes: Buffer): { mime: string; ext: string } | null {
  const hit = SNIFF.find((s) => s.test(bytes));
  return hit ? { mime: hit.mime, ext: hit.ext } : null;
}

/** Base64 or a data: URL → bytes. Exported for tests. */
export function decodeBase64Image(input: string): Buffer {
  const raw = input.trim().replace(/^data:[^;,]+;base64,/i, "").replace(/\s+/g, "");
  if (!raw || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) throw new Error("imageBase64 isn't valid base64.");
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function assertPublicHttps(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("imageUrl isn't a valid URL.");
  }
  if (url.protocol !== "https:") throw new Error("imageUrl must be an https link.");
  if (url.port && url.port !== "443") throw new Error("imageUrl must use the standard https port.");
  if (url.username || url.password) throw new Error("imageUrl can't contain credentials.");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("imageUrl must be a public website.");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error(`Couldn't find ${host}.`);
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error("imageUrl must be a public website.");
  return url;
}

async function downloadImage(raw: string): Promise<Buffer> {
  let url = await assertPublicHttps(raw);
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(url, { headers: { Accept: "image/*" }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) break;
    url = await assertPublicHttps(new URL(location, url).toString());
  }
  if (!res || !res.ok) throw new Error(`The image link answered ${res?.status ?? "nothing"}.`);
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new Error("That image is larger than 15 MB.");
  const reader = res.body?.getReader();
  if (!reader) throw new Error("The image link returned nothing.");
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("That image is larger than 15 MB.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function slugify(value: string) {
  return value.toLowerCase().trim().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "image";
}

const upload: ToolDef = {
  name: "media_upload_image",
  title: "Upload an image to the media library",
  description:
    "Stores an approved image (PNG, JPEG, WebP or GIF, up to 15 MB) in the MJG media library and returns its public URL and media id. " +
    "Send EITHER imageBase64 (raw base64 or a data: URL) OR imageUrl (a public https link to the image file). " +
    "Use the returned url as featuredImageUrl on an article (create_blog_post / update_blog_post / blog_update_live) or as an <img src> in an email. " +
    "Always give altText describing the image for screen readers.",
  domain: "media",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Library title, e.g. 'Article header: Guardrails before drift'." },
      altText: { type: "string", description: "What the image shows, for screen readers." },
      imageBase64: { type: "string", description: "The image as base64 or a data: URL." },
      imageUrl: { type: "string", description: "A public https link to the image file." },
      purpose: { type: "string", enum: ["article", "email", "social", "other"], description: "What it's for (default other)." },
      filename: { type: "string", description: "Original file name, for reference." },
    },
    required: ["title", "altText"],
  },
  risk: "write",
  minRole: "super_admin",
  summarize: (a: { title: string }) => `Upload image “${a.title}” to the media library`,
  record: { entity: "media_asset", id: (_a, r) => r?.mediaId },
  run: async (args: { title: string; altText: string; imageBase64?: string; imageUrl?: string; purpose?: string; filename?: string }, ctx) => {
    const title = String(args.title ?? "").trim();
    const altText = String(args.altText ?? "").trim();
    if (!title) throw new Error("title is required.");
    if (!altText) throw new Error("altText is required.");
    if (Boolean(args.imageBase64) === Boolean(args.imageUrl)) throw new Error("Send exactly one of imageBase64 or imageUrl.");

    const bytes = args.imageBase64 ? decodeBase64Image(args.imageBase64) : await downloadImage(String(args.imageUrl));
    if (bytes.length === 0) throw new Error("The image is empty.");
    if (bytes.length > MAX_BYTES) throw new Error("That image is larger than 15 MB.");
    const kind = sniffImage(bytes);
    if (!kind) throw new Error("That isn't a PNG, JPEG, WebP or GIF image. (SVG isn't accepted.)");

    const db = createSupabaseAdminClient();
    const purpose = args.purpose ?? "other";
    const path = `images/${new Date().toISOString().slice(0, 10)}/${randomUUID()}${kind.ext}`;
    const { error: upErr } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: kind.mime, upsert: false });
    if (upErr) throw new Error(`Upload failed: ${upErr.message}`);
    const { data: pub } = db.storage.from(BUCKET).getPublicUrl(path);

    // Library row, so it shows in Media Studio. Draft + private: it's an asset for
    // articles and emails, not an item on the member portal.
    const { data: row, error } = await db
      .from("media_assets")
      .insert({
        title,
        slug: `${slugify(title)}-${randomBytes(3).toString("hex")}`,
        asset_type: "photo",
        source_type: "upload",
        file_url: pub.publicUrl,
        storage_bucket: BUCKET,
        storage_path: path,
        mime_type: kind.mime,
        file_size: bytes.length,
        description: altText,
        status: "draft",
        visibility: "private",
        metadata: {
          alt_text: altText,
          purpose,
          resource_type: "image",
          original_filename: args.filename ?? null,
          source_url: args.imageUrl ?? null,
          uploaded_via: ctx.via,
          client: ctx.clientLabel ?? null,
        },
        created_by: ctx.actorId,
        updated_by: ctx.actorId,
      })
      .select("id")
      .single();
    if (error) {
      await db.storage.from(BUCKET).remove([path]).catch(() => undefined);
      throw new Error(`Saving to the library failed: ${error.message}`);
    }
    return { mediaId: row.id, url: pub.publicUrl, mimeType: kind.mime, bytes: bytes.length, altText };
  },
};

export const MEDIA_TOOLS: ToolDef[] = [upload];
