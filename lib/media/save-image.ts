import { randomBytes, randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// Stores image bytes in the media library's public bucket and creates the
// media_assets row (draft + private: an asset for articles and emails, not a
// member-portal item). Used by uploads and AI generation.

export const MEDIA_BUCKET = "media-assets";

function slugify(value: string) {
  return value.toLowerCase().trim().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "image";
}

export async function saveImageToLibrary(input: {
  bytes: Buffer;
  mime: string;
  ext: string;
  title: string;
  altText: string;
  sourceType?: string;
  metadata?: Record<string, unknown>;
  actorId: string | null;
}): Promise<{ mediaId: string; url: string; path: string }> {
  const db = createSupabaseAdminClient();
  const path = `images/${new Date().toISOString().slice(0, 10)}/${randomUUID()}${input.ext}`;
  const { error: upErr } = await db.storage.from(MEDIA_BUCKET).upload(path, input.bytes, { contentType: input.mime, upsert: false });
  if (upErr) throw new Error(`Upload failed: ${upErr.message}`);
  const { data: pub } = db.storage.from(MEDIA_BUCKET).getPublicUrl(path);
  const { data: row, error } = await db
    .from("media_assets")
    .insert({
      title: input.title,
      slug: `${slugify(input.title)}-${randomBytes(3).toString("hex")}`,
      asset_type: "photo",
      source_type: input.sourceType ?? "upload",
      file_url: pub.publicUrl,
      storage_bucket: MEDIA_BUCKET,
      storage_path: path,
      mime_type: input.mime,
      file_size: input.bytes.length,
      description: input.altText,
      status: "draft",
      visibility: "private",
      metadata: { alt_text: input.altText, resource_type: "image", ...(input.metadata ?? {}) },
      created_by: input.actorId,
      updated_by: input.actorId,
    })
    .select("id")
    .single();
  if (error) {
    await db.storage.from(MEDIA_BUCKET).remove([path]).catch(() => undefined);
    throw new Error(`Saving to the library failed: ${error.message}`);
  }
  return { mediaId: row.id, url: pub.publicUrl, path };
}
