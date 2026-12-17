import { NextResponse } from "next/server";
import { archiveAutomation, getAutomation, saveDraft, setAutomationStatus, updateSettings } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    await staff(request);
    return NextResponse.json({ ok: true, automation: await getAutomation((await params).id) });
  } catch (error) { return fail(error); }
}

/** Autosave the draft. `rev` guards against overwriting someone else's save. */
export async function PUT(request: Request, { params }: Ctx) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    const result = await saveDraft((await params).id, body.draft, typeof body.rev === "number" ? body.rev : null, actor.id);
    if ("conflict" in result) return NextResponse.json({ conflict: true }, { status: 409 });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) { return fail(error); }
}

/** Settings and on/off. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    const { id } = await params;
    if (body.status === "active" || body.status === "paused") await setAutomationStatus(id, body.status, actor.id);
    await updateSettings(id, { description: body.description, enrollment: body.enrollment, daily_cap: body.daily_cap }, actor.id);
    return NextResponse.json({ ok: true });
  } catch (error) { return fail(error); }
}

export async function DELETE(request: Request, { params }: Ctx) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    await archiveAutomation((await params).id, actor.id);
    return NextResponse.json({ ok: true });
  } catch (error) { return fail(error); }
}
