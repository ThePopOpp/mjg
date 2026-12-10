import { openSecret, sealSecret } from "@/lib/integrations/secret-box";
import { saveImageToLibrary } from "@/lib/media/save-image";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sniffImage } from "@/lib/tools/media";
import {
  ASPECT_RATIOS,
  DEFAULT_MODEL,
  GeminiError,
  IMAGE_SIZES,
  PRICE_PER_IMAGE,
  callGemini,
  type AspectRatio,
  type Background,
  type ImageSize,
  type InputImage,
} from "./gemini";
import { buildPrompt, checkPrompt } from "./rules";

// AI image generation for the media library (Gemini Nano Banana 3). Every
// image is saved to Media Studio and logged in image_generations (who, prompt,
// model, cost). Server-only: the API key never reaches the browser.

const db = () => createSupabaseAdminClient();

export type ImageSettings = {
  hasKey: boolean;
  keySource: "dashboard" | "env" | null;
  keyLast4: string | null;
  model: string;
  dailyCap: number;
  monthlyBudgetUsd: number | null;
  brandPreambleEnabled: boolean;
};

async function settingsRow() {
  const { data } = await db().from("image_generation_settings").select("*").eq("id", 1).maybeSingle();
  return data as null | { api_key_enc: string | null; api_key_last4: string | null; model: string; daily_cap: number; monthly_budget_usd: number | null; brand_preamble_enabled: boolean };
}

export async function getImageSettings(): Promise<ImageSettings> {
  const row = await settingsRow();
  const envKey = process.env.GEMINI_API_KEY?.trim();
  const keySource = row?.api_key_enc ? "dashboard" : envKey ? "env" : null;
  return {
    hasKey: Boolean(keySource),
    keySource,
    keyLast4: row?.api_key_enc ? row.api_key_last4 : envKey ? envKey.slice(-4) : null,
    model: row?.model || DEFAULT_MODEL,
    dailyCap: row?.daily_cap ?? 50,
    monthlyBudgetUsd: row?.monthly_budget_usd === null || row?.monthly_budget_usd === undefined ? null : Number(row.monthly_budget_usd),
    brandPreambleEnabled: row?.brand_preamble_enabled ?? true,
  };
}

async function apiKey(): Promise<string> {
  const row = await settingsRow();
  const key = openSecret(row?.api_key_enc) ?? process.env.GEMINI_API_KEY?.trim() ?? null;
  if (!key) throw new GeminiError("Add a Gemini API key first (Media Studio → Photos → Generate → Settings).", "auth");
  return key;
}

export async function saveImageSettings(
  input: { apiKey?: string | null; clearKey?: boolean; model?: string; dailyCap?: number; monthlyBudgetUsd?: number | null; brandPreambleEnabled?: boolean },
  actorId: string | null,
) {
  const patch: Record<string, unknown> = { id: 1, updated_by: actorId, updated_at: new Date().toISOString() };
  if (input.clearKey) Object.assign(patch, { api_key_enc: null, api_key_last4: null });
  else if (input.apiKey && input.apiKey.trim()) {
    const k = input.apiKey.trim();
    if (k.length < 20 || /\s/.test(k)) throw new Error("That doesn't look like a Gemini API key.");
    Object.assign(patch, { api_key_enc: sealSecret(k), api_key_last4: k.slice(-4) });
  }
  if (input.model !== undefined) {
    const m = String(input.model).trim();
    if (!/^[a-z0-9][a-z0-9.\-]{2,80}$/.test(m)) throw new Error("Model id looks wrong (e.g. gemini-nano-banana-3).");
    patch.model = m;
  }
  if (input.dailyCap !== undefined) patch.daily_cap = Math.max(0, Math.min(1000, Math.floor(Number(input.dailyCap) || 0)));
  if (input.monthlyBudgetUsd !== undefined) patch.monthly_budget_usd = input.monthlyBudgetUsd === null || input.monthlyBudgetUsd === ("" as any) ? null : Math.max(0, Number(input.monthlyBudgetUsd));
  if (input.brandPreambleEnabled !== undefined) patch.brand_preamble_enabled = Boolean(input.brandPreambleEnabled);
  const { error } = await db().from("image_generation_settings").upsert(patch);
  if (error) throw new Error(error.message);
  return getImageSettings();
}

/** Free check: asks Google for the model's details with the stored key. */
export async function testImageConnection() {
  const [key, s] = [await apiKey(), await getImageSettings()];
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}`, {
    headers: { "x-goog-api-key": key },
    signal: AbortSignal.timeout(15_000),
  }).catch((e) => {
    throw new Error(`Couldn't reach Google: ${e instanceof Error ? e.message : String(e)}`);
  });
  const json: any = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api key/i.test(json?.error?.message ?? ""))) return { ok: false, message: "Google rejected the key." };
  if (res.status === 404) return { ok: false, message: `The key works, but model "${s.model}" isn't available to it. Check the model id or the project's paid tier.` };
  if (!res.ok) return { ok: false, message: `Google answered ${res.status}: ${String(json?.error?.message ?? "").slice(0, 200)}` };
  return { ok: true, message: `Connected. Model: ${json?.displayName ?? s.model}.` };
}

// ── Usage limits ─────────────────────────────────────────────────────────────

export async function usageNow() {
  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString();
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [{ count }, { data: month }] = await Promise.all([
    db().from("image_generations").select("id", { count: "exact", head: true }).eq("status", "ok").gte("created_at", since24h),
    db().from("image_generations").select("est_cost_usd").eq("status", "ok").gte("created_at", monthStart.toISOString()),
  ]);
  const spend = (month ?? []).reduce((sum, r) => sum + Number(r.est_cost_usd ?? 0), 0);
  return { last24h: count ?? 0, monthSpendUsd: Math.round(spend * 100) / 100 };
}

async function assertWithinLimits(cost: number) {
  const [s, u] = await Promise.all([getImageSettings(), usageNow()]);
  if (u.last24h >= s.dailyCap) throw new GeminiError(`The daily image limit (${s.dailyCap} in 24 hours) has been reached. A Super Admin can raise it in the generator's settings.`, "quota");
  if (s.monthlyBudgetUsd !== null && u.monthSpendUsd + cost > s.monthlyBudgetUsd)
    throw new GeminiError(`This would go over the monthly image budget ($${s.monthlyBudgetUsd}; about $${u.monthSpendUsd} used).`, "quota");
  return s;
}

export function estimateCost(size: ImageSize, count = 1) {
  return Math.round(PRICE_PER_IMAGE[size] * count * 10000) / 10000;
}

// ── Generation ───────────────────────────────────────────────────────────────

async function mediaImage(mediaId: string): Promise<InputImage & { id: string; title: string }> {
  const { data, error } = await db().from("media_assets").select("id, title, storage_bucket, storage_path, file_url, mime_type, asset_type").eq("id", mediaId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`Media ${mediaId} not found.`);
  let bytes: Buffer | null = null;
  if (data.storage_bucket && data.storage_path) {
    const { data: blob } = await db().storage.from(data.storage_bucket).download(data.storage_path);
    if (blob) bytes = Buffer.from(await blob.arrayBuffer());
  }
  if (!bytes) throw new Error(`“${data.title}” isn't a stored image file, so it can't be used as a reference.`);
  const kind = sniffImage(bytes);
  if (!kind) throw new Error(`“${data.title}” isn't a PNG, JPEG, WebP or GIF image.`);
  if (bytes.length > 7 * 1024 * 1024) throw new Error(`“${data.title}” is too large to use as a reference (max 7 MB).`);
  return { id: data.id, title: data.title, mime: kind.mime, data: bytes.toString("base64") };
}

async function interactionFor(mediaId: string): Promise<string | null> {
  const { data } = await db()
    .from("image_generations")
    .select("interaction_id")
    .eq("media_asset_id", mediaId)
    .eq("status", "ok")
    .not("interaction_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  // Google keeps paid-tier interactions 55 days; older chains fail, so we fall back to sending the image.
  return data?.interaction_id ?? null;
}

export type GenerateInput = {
  kind?: "generate" | "edit" | "upscale" | "remove_background";
  prompt?: string;
  title?: string;
  altText?: string;
  aspectRatio?: string | null;
  imageSize?: string;
  background?: Background;
  referenceMediaIds?: string[];
  /** Edit this library image (chains on its Gemini interaction when we have it). */
  sourceMediaId?: string | null;
  previousInteractionId?: string | null;
  useBrandStyle?: boolean;
  purpose?: string;
  via: string;
  actorId: string | null;
};

export async function generateImage(input: GenerateInput) {
  const kind = input.kind ?? "generate";
  const imageSize = (IMAGE_SIZES as readonly string[]).includes(String(input.imageSize)) ? (input.imageSize as ImageSize) : kind === "upscale" ? "4K" : "1K";
  if (kind === "upscale" && imageSize !== "4K" && imageSize !== "8K") throw new Error("Upscale to 4K or 8K.");
  const aspectRatio = input.aspectRatio && (ASPECT_RATIOS as readonly string[]).includes(input.aspectRatio) ? (input.aspectRatio as AspectRatio) : null;
  if (input.aspectRatio && !aspectRatio) throw new Error(`Aspect ratio must be one of ${ASPECT_RATIOS.join(", ")}.`);
  const background: Background = kind === "remove_background" ? "transparent" : input.background ?? "auto";
  const userPrompt = String(input.prompt ?? "").trim();
  if (kind !== "upscale" && kind !== "remove_background" && !userPrompt) throw new Error("Describe the image you want.");
  if (userPrompt.length > 4000) throw new Error("The prompt is too long (max 4,000 characters).");
  if ((kind === "edit" || kind === "upscale" || kind === "remove_background") && !input.sourceMediaId && !input.previousInteractionId)
    throw new Error("Pick the library image to work on.");

  const blocked = checkPrompt(userPrompt);
  const cost = estimateCost(imageSize);
  const settings = await assertWithinLimits(cost);
  const finalPrompt =
    kind === "upscale" ? "" : buildPrompt(kind === "remove_background" ? "Remove the background completely, keeping the main subject unchanged, on a transparent background." : userPrompt, { brand: (input.useBrandStyle ?? true) && settings.brandPreambleEnabled, kind });

  const log = async (fields: Record<string, unknown>) =>
    db().from("image_generations").insert({
      created_by: input.actorId, via: input.via, kind, prompt: userPrompt || null, final_prompt: finalPrompt || null, model: settings.model,
      aspect_ratio: aspectRatio, image_size: imageSize, background, reference_media_ids: input.referenceMediaIds ?? [],
      previous_interaction_id: input.previousInteractionId ?? null, ...fields,
    }).select("id").single();

  if (blocked) {
    await log({ status: "blocked", error: blocked });
    throw new GeminiError(blocked, "blocked");
  }

  // Source image: chain on the interaction for edits when we can; upscale and
  // background removal always send the actual image.
  const images: InputImage[] = [];
  let previousInteractionId = input.previousInteractionId ?? null;
  let sourceTitle: string | null = null;
  if (input.sourceMediaId) {
    const chained = kind === "edit" ? await interactionFor(input.sourceMediaId) : null;
    if (chained && !previousInteractionId) previousInteractionId = chained;
    const src = await mediaImage(input.sourceMediaId);
    sourceTitle = src.title;
    if (!chained || kind !== "edit") images.push({ mime: src.mime, data: src.data });
  }
  for (const id of (input.referenceMediaIds ?? []).slice(0, 6)) {
    const ref = await mediaImage(id);
    images.push({ mime: ref.mime, data: ref.data });
  }

  const key = await apiKey();
  let result;
  try {
    try {
      result = await callGemini(key, { model: settings.model, prompt: finalPrompt, images, aspectRatio, imageSize, background, previousInteractionId, task: kind === "upscale" ? "upscale" : null });
    } catch (e) {
      // An expired chain: retry once with the image itself.
      if (previousInteractionId && input.sourceMediaId && kind === "edit" && e instanceof GeminiError && e.kind === "invalid") {
        const src = await mediaImage(input.sourceMediaId);
        previousInteractionId = null;
        result = await callGemini(key, { model: settings.model, prompt: finalPrompt, images: [{ mime: src.mime, data: src.data }, ...images], aspectRatio, imageSize, background, previousInteractionId: null });
      } else throw e;
    }
  } catch (e) {
    const err = e instanceof GeminiError ? e : new GeminiError(e instanceof Error ? e.message : String(e), "server");
    await log({ status: err.kind === "blocked" ? "blocked" : "error", error: err.message.slice(0, 500), previous_interaction_id: previousInteractionId });
    throw err;
  }

  const img = result.images[result.images.length - 1];
  const bytes = Buffer.from(img.data, "base64");
  const sniffed = sniffImage(bytes);
  if (!sniffed) {
    await log({ status: "error", error: "Gemini returned data that isn't an image." });
    throw new GeminiError("Gemini returned data that isn't an image.", "server");
  }
  const label = kind === "upscale" ? `Upscaled ${imageSize}` : kind === "remove_background" ? "Background removed" : kind === "edit" ? "Edited" : "Generated";
  const title = String(input.title ?? "").trim() || (sourceTitle ? `${sourceTitle} (${label.toLowerCase()})` : `${label}: ${userPrompt.slice(0, 60)}`);
  const altText = String(input.altText ?? "").trim() || (kind === "generate" || kind === "edit" ? userPrompt.slice(0, 250) : `${sourceTitle ?? "Image"}`);
  const saved = await saveImageToLibrary({
    bytes, mime: sniffed.mime, ext: sniffed.ext, title: title.slice(0, 160), altText, actorId: input.actorId,
    metadata: {
      purpose: input.purpose ?? "other", ai_generated: true, ai_model: settings.model, ai_prompt: userPrompt || null, ai_kind: kind,
      ai_interaction_id: result.interactionId, ai_source_media_id: input.sourceMediaId ?? null, uploaded_via: input.via,
      content_credentials: "SynthID + C2PA (Google)",
    },
  });
  await log({ status: "ok", interaction_id: result.interactionId, media_asset_id: saved.mediaId, est_cost_usd: cost, previous_interaction_id: previousInteractionId });
  return { mediaId: saved.mediaId, url: saved.url, interactionId: result.interactionId, title, altText, imageSize, aspectRatio, estCostUsd: cost, note: result.text || undefined };
}

export async function recentGenerations(limit = 30) {
  const { data, error } = await db()
    .from("image_generations")
    .select("id, kind, prompt, status, error, image_size, aspect_ratio, est_cost_usd, created_at, via, media_asset_id, media_assets(file_url, title), profiles:created_by(full_name, email)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
}
