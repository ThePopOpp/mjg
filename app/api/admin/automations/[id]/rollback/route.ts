import { NextResponse } from "next/server";
import { rollbackAutomation } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    if (!body.versionId) return NextResponse.json({ error: "versionId is required." }, { status: 400 });
    return NextResponse.json({ ok: true, ...(await rollbackAutomation((await params).id, body.versionId, actor.id)) });
  } catch (error) { return fail(error); }
}
