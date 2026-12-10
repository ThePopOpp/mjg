// Gemini image generation over REST (Interactions API), no SDK dependency.
// Verified 2026-12-10 against aistudio.google.com/docs/image-generation and the
// Interactions API reference: POST /v1beta/interactions with model, input
// (string or parts), response_format {type:"image", aspect_ratio, image_size,
// mime_type, background}, generation_config {thinking_level, image_config.task},
// previous_interaction_id. Images come back in steps[type=model_output].content[type=image].data.
// The request builder and parser are pure (tested); callGemini does the fetch.

export const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const DEFAULT_MODEL = "gemini-nano-banana-3";

export const ASPECT_RATIOS = ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1"] as const;
export const IMAGE_SIZES = ["1K", "2K", "4K", "8K"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export type ImageSize = (typeof IMAGE_SIZES)[number];
export type Background = "auto" | "opaque" | "transparent";

/** Published Standard-tier prices per output image (model card, Dec 2026). */
export const PRICE_PER_IMAGE: Record<ImageSize, number> = { "1K": 0.0336, "2K": 0.0504, "4K": 0.113, "8K": 0.3402 };

export type InputImage = { mime: string; data: string /* base64 */ };

export type GeminiRequest = {
  model: string;
  prompt?: string;
  images?: InputImage[];
  aspectRatio?: AspectRatio | null;
  imageSize?: ImageSize;
  background?: Background;
  previousInteractionId?: string | null;
  task?: "upscale" | null;
  thinkingLevel?: "minimal" | "medium" | "high";
};

export function buildRequestBody(r: GeminiRequest): Record<string, unknown> {
  const background = r.background ?? "auto";
  const parts: Array<Record<string, unknown>> = [];
  if (r.prompt && r.task !== "upscale") parts.push({ type: "text", text: r.prompt });
  for (const img of r.images ?? []) parts.push({ type: "image", mime_type: img.mime, data: img.data });
  const response_format: Record<string, unknown> = {
    type: "image",
    // PNG keeps transparency and quality; the library stores it as is.
    mime_type: "image/png",
    image_size: r.imageSize ?? (r.task === "upscale" ? "4K" : "1K"),
  };
  if (background !== "auto") response_format.background = background;
  // Upscale rejects aspect_ratio (it keeps the input's shape).
  if (r.aspectRatio && r.task !== "upscale") response_format.aspect_ratio = r.aspectRatio;
  const body: Record<string, unknown> = {
    model: r.model,
    input: parts.length === 1 && parts[0].type === "text" ? r.prompt : parts,
    response_format,
  };
  const generation_config: Record<string, unknown> = {};
  if (r.task === "upscale") generation_config.image_config = { task: "upscale" };
  else if (r.thinkingLevel) generation_config.thinking_level = r.thinkingLevel;
  if (Object.keys(generation_config).length) body.generation_config = generation_config;
  if (r.previousInteractionId) body.previous_interaction_id = r.previousInteractionId;
  return body;
}

export type GeminiImage = { mime: string; data: string };
export type GeminiResult = { interactionId: string | null; images: GeminiImage[]; text: string; status: string | null; usage: Record<string, unknown> | null };

export function parseResponse(json: any): GeminiResult {
  const images: GeminiImage[] = [];
  const texts: string[] = [];
  for (const step of Array.isArray(json?.steps) ? json.steps : []) {
    if (step?.type !== "model_output") continue;
    for (const c of Array.isArray(step.content) ? step.content : []) {
      if (c?.type === "image" && typeof c.data === "string") images.push({ mime: c.mime_type || "image/png", data: c.data });
      if (c?.type === "text" && typeof c.text === "string") texts.push(c.text);
    }
  }
  // Convenience field some responses carry.
  if (!images.length && typeof json?.output_image?.data === "string") images.push({ mime: json.output_image.mime_type || "image/png", data: json.output_image.data });
  return { interactionId: typeof json?.id === "string" ? json.id : null, images, text: texts.join("\n").trim(), status: json?.status ?? null, usage: json?.usage ?? null };
}

export type GeminiErrorKind = "auth" | "quota" | "blocked" | "invalid" | "server" | "network";

export class GeminiError extends Error {
  kind: GeminiErrorKind;
  httpStatus?: number;
  constructor(message: string, kind: GeminiErrorKind, httpStatus?: number) {
    super(message);
    this.kind = kind;
    this.httpStatus = httpStatus;
  }
}

/** Plain-language error from an HTTP failure. */
export function describeHttpError(status: number, raw: any): GeminiError {
  // Google sometimes wraps the error object in an array.
  const body = Array.isArray(raw) ? raw[0] : raw;
  const detail = String(body?.error?.message ?? body?.message ?? "").slice(0, 300);
  if (status === 401 || status === 403 || /api key|API_KEY_INVALID/i.test(detail + JSON.stringify(body?.error?.details ?? "")))
    return new GeminiError("Google rejected the Gemini API key. Check it in Media Studio → Photos → Generate → Settings (it needs a paid AI Studio project).", "auth", status);
  if (status === 429) return new GeminiError("Gemini quota or rate limit reached. Try again shortly, or raise the limit in Google AI Studio.", "quota", status);
  if (status === 400 && /safety|blocked|policy|prohibited/i.test(detail)) return new GeminiError(`Google declined this prompt for safety reasons. Rephrase it. (${detail})`, "blocked", status);
  if (status === 400) return new GeminiError(`Gemini couldn't use that request: ${detail || "invalid argument"}.`, "invalid", status);
  return new GeminiError(`Gemini error ${status}${detail ? `: ${detail}` : ""}.`, "server", status);
}

export async function callGemini(apiKey: string, req: GeminiRequest, timeoutMs = 120_000): Promise<GeminiResult> {
  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json", "Api-Revision": "2026-05-20" },
      body: JSON.stringify(buildRequestBody(req)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new GeminiError(`Couldn't reach Gemini: ${e instanceof Error ? e.message : String(e)}`, "network");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw describeHttpError(res.status, json);
  const out = parseResponse(json);
  if (!out.images.length) {
    const why = Array.isArray(json?.errors) && json.errors[0]?.message ? json.errors[0].message : out.text;
    if (out.status === "failed" || out.status === "incomplete" || /safety|block|policy|can't|cannot/i.test(why ?? ""))
      throw new GeminiError(`No image was made${why ? `: ${String(why).slice(0, 300)}` : " (likely a safety block). Rephrase the prompt."}`, "blocked");
    throw new GeminiError(`Gemini returned no image${out.text ? `: ${out.text.slice(0, 300)}` : "."}`, "server");
  }
  return out;
}
