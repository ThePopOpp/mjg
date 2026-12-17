import { NextResponse } from "next/server";
import { publishAutomation, publishPreview } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    await staff(request);
    const days = Number(new URL(request.url).searchParams.get("backfillDays") ?? 0) || 0;
    return NextResponse.json({ ok: true, preview: await publishPreview((await params).id, days) });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request, { params }: Ctx) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    return NextResponse.json({ ok: true, ...(await publishAutomation((await params).id, { note: body.note, backfillDays: Number(body.backfillDays) || 0, actorId: actor.id })) });
  } catch (error) { return fail(error); }
}
