import { NextResponse } from "next/server";
import { GeminiError } from "@/lib/images/gemini";
import { generateImage, getImageSettings, recentGenerations, saveImageSettings, testImageConnection, usageNow } from "@/lib/images/server";
import { ROLES } from "@/lib/rbac/roles";
import { requireUserManager } from "@/lib/user-management/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/** Media Studio → Photos → Generate. Generation: Super Admin / Admin. Settings (API key): Super Admin only. */
export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  let actor: { id: string; role: string };
  try {
    actor = await requireUserManager(request, body.actionToken);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Not allowed." }, { status: 403 });
  }
  const superAdmin = actor.role === ROLES.SUPER_ADMIN;
  try {
    switch (body.action) {
      case "state":
        return NextResponse.json({ settings: await getImageSettings(), usage: await usageNow(), recent: await recentGenerations(24), canManage: superAdmin });
      case "settings":
        if (!superAdmin) return NextResponse.json({ error: "Only a Super Admin can change image settings." }, { status: 403 });
        return NextResponse.json({ settings: await saveImageSettings(body.settings ?? {}, actor.id) });
      case "test":
        return NextResponse.json(await testImageConnection());
      case "generate":
        return NextResponse.json(
          await generateImage({
            kind: body.kind, prompt: body.prompt, title: body.title, altText: body.altText, aspectRatio: body.aspectRatio || null,
            imageSize: body.imageSize, background: body.background, referenceMediaIds: Array.isArray(body.referenceMediaIds) ? body.referenceMediaIds : [],
            sourceMediaId: body.sourceMediaId || null, useBrandStyle: body.useBrandStyle !== false, purpose: body.purpose, via: "dashboard", actorId: actor.id,
          }),
        );
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    const status = error instanceof GeminiError && error.kind === "quota" ? 429 : 400;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed." }, { status });
  }
}
