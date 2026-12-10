import { PRICE_PER_IMAGE, ASPECT_RATIOS } from "@/lib/images/gemini";
import { estimateCost, generateImage, getImageSettings, usageNow } from "@/lib/images/server";
import type { ToolDef } from "./types";

// AI image generation (Gemini Nano Banana 3) through the connector. Images are
// saved straight to the media library; the returned url works as an article's
// featuredImageUrl or an <img> in a campaign. Ordinary 1K/2K images are "write";
// 4K/8K output and upscales cost more, so they need approval (preview → mjg_confirm).

const PRESETS = "Article header 16:9, email banner 21:9, social 1:1 / 4:5 / 9:16.";

const common = {
  title: { type: "string", description: "Library title. Defaults from the prompt." },
  altText: { type: "string", description: "What the image shows, for screen readers. Defaults to the prompt." },
  purpose: { type: "string", enum: ["article", "email", "social", "other"] },
};

const sizeOf = (a: { imageSize?: string }) => (a.imageSize && a.imageSize in PRICE_PER_IMAGE ? (a.imageSize as keyof typeof PRICE_PER_IMAGE) : "1K");

const generate: ToolDef = {
  name: "media_generate_image",
  title: "Generate an image (Nano Banana 3)",
  description:
    `Creates an image with Google's Nano Banana 3, saves it to the MJG media library and returns { mediaId, url, interactionId }. ${PRESETS} ` +
    "The MJG house style (warm gold/ink palette, editorial) is added unless useBrandStyle is false. Never request Michael Gauthier, his family, real people or the book cover: those are refused. " +
    "Use referenceMediaIds (library images) for consistency. 1K/2K only here; for 4K/8K use media_generate_image_hd (needs approval). About $0.03–0.05 per image.",
  domain: "media",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "What to make. Be concrete: subject, setting, mood, composition, any exact text." },
      aspectRatio: { type: "string", enum: [...ASPECT_RATIOS] },
      imageSize: { type: "string", enum: ["1K", "2K"], description: "Default 1K." },
      transparent: { type: "boolean", description: "Transparent PNG background (icons, cut-outs)." },
      useBrandStyle: { type: "boolean", description: "Add the MJG house style (default true)." },
      referenceMediaIds: { type: "array", items: { type: "string" }, description: "Up to 6 library images to keep style/subject consistent." },
      ...common,
    },
    required: ["prompt"],
  },
  risk: "write",
  minRole: "super_admin",
  record: { entity: "media_asset", id: (_a, r) => r?.mediaId },
  run: async (a, ctx) => {
    if (a.imageSize && !["1K", "2K"].includes(a.imageSize)) throw new Error("Use media_generate_image_hd for 4K or 8K.");
    return generateImage({ ...a, kind: "generate", background: a.transparent ? "transparent" : "auto", via: `mcp:${ctx.clientLabel ?? "client"}`, actorId: ctx.actorId });
  },
};

const generateHd: ToolDef = {
  name: "media_generate_image_hd",
  title: "Generate a 4K/8K image",
  description: "Like media_generate_image but at 4K (~$0.11) or 8K (~$0.34). Needs approval: the preview shows the cost.",
  domain: "media",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string" },
      aspectRatio: { type: "string", enum: [...ASPECT_RATIOS] },
      imageSize: { type: "string", enum: ["4K", "8K"] },
      transparent: { type: "boolean" },
      useBrandStyle: { type: "boolean" },
      referenceMediaIds: { type: "array", items: { type: "string" } },
      ...common,
    },
    required: ["prompt", "imageSize"],
  },
  risk: "high",
  minRole: "super_admin",
  record: { entity: "media_asset", id: (_a, r) => r?.mediaId },
  summarize: (a) => `Generate a ${a.imageSize} image (~$${estimateCost(sizeOf(a))}): ${String(a.prompt).slice(0, 80)}`,
  preview: async (a) => ({ prompt: a.prompt, imageSize: a.imageSize, aspectRatio: a.aspectRatio ?? "model default", estimatedCostUsd: estimateCost(sizeOf(a)), usage: await usageNow(), limits: await getImageSettings().then((s) => ({ dailyCap: s.dailyCap, monthlyBudgetUsd: s.monthlyBudgetUsd })) }),
  run: async (a, ctx) => generateImage({ ...a, kind: "generate", background: a.transparent ? "transparent" : "auto", via: `mcp:${ctx.clientLabel ?? "client"}`, actorId: ctx.actorId }),
};

const edit: ToolDef = {
  name: "media_edit_image",
  title: "Edit a library image",
  description:
    "Changes a library image with an instruction (e.g. 'make it dusk', 'remove the mug', 'add warm light'), or set removeBackground for a transparent cut-out. " +
    "Continues the same Gemini conversation when the image was generated here, so follow-up edits stay consistent. Saves the result as a NEW library image; the original is kept.",
  domain: "media",
  inputSchema: {
    type: "object",
    properties: {
      mediaId: { type: "string", description: "The library image to change." },
      prompt: { type: "string", description: "The change to make (not needed for removeBackground)." },
      removeBackground: { type: "boolean" },
      aspectRatio: { type: "string", enum: [...ASPECT_RATIOS] },
      imageSize: { type: "string", enum: ["1K", "2K"] },
      ...common,
    },
    required: ["mediaId"],
  },
  risk: "write",
  minRole: "super_admin",
  record: { entity: "media_asset", id: (_a, r) => r?.mediaId },
  run: async (a, ctx) =>
    generateImage({ ...a, kind: a.removeBackground ? "remove_background" : "edit", sourceMediaId: a.mediaId, useBrandStyle: false, via: `mcp:${ctx.clientLabel ?? "client"}`, actorId: ctx.actorId }),
};

const upscale: ToolDef = {
  name: "media_upscale_image",
  title: "Upscale a library image",
  description: "Upscales a library image to 4K (~$0.11) or 8K (~$0.34; needs a 2K-class source) and saves it as a new library image. Needs approval: the preview shows the cost.",
  domain: "media",
  inputSchema: { type: "object", properties: { mediaId: { type: "string" }, imageSize: { type: "string", enum: ["4K", "8K"] }, ...common }, required: ["mediaId", "imageSize"] },
  risk: "high",
  minRole: "super_admin",
  record: { entity: "media_asset", id: (_a, r) => r?.mediaId },
  summarize: (a) => `Upscale media ${a.mediaId} to ${a.imageSize} (~$${estimateCost(sizeOf(a))})`,
  preview: async (a) => ({ mediaId: a.mediaId, imageSize: a.imageSize, estimatedCostUsd: estimateCost(sizeOf(a)), usage: await usageNow() }),
  run: async (a, ctx) => generateImage({ ...a, kind: "upscale", sourceMediaId: a.mediaId, via: `mcp:${ctx.clientLabel ?? "client"}`, actorId: ctx.actorId }),
};

const status: ToolDef = {
  name: "media_image_generator_status",
  title: "Image generator status",
  description: "Whether image generation is set up (key present, model), today's count vs the daily limit, this month's estimated spend and prices per size.",
  domain: "media",
  inputSchema: { type: "object", properties: {} },
  risk: "read",
  minRole: "super_admin",
  run: async () => {
    const s = await getImageSettings();
    return { configured: s.hasKey, model: s.model, dailyCap: s.dailyCap, monthlyBudgetUsd: s.monthlyBudgetUsd, brandStyleDefault: s.brandPreambleEnabled, usage: await usageNow(), pricePerImageUsd: PRICE_PER_IMAGE };
  },
};

export const IMAGE_TOOLS: ToolDef[] = [generate, generateHd, edit, upscale, status];
