import { NextResponse } from "next/server";
import { runTest } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

/** Plays the current draft to a staff address: waits skipped, texts and tags not applied. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    const to = String(body.to || actor.email || "");
    return NextResponse.json({ ok: true, run: await runTest((await params).id, to, actor.id, body.firstName) });
  } catch (error) { return fail(error); }
}
