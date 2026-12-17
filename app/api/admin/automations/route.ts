import { NextResponse } from "next/server";
import { createAutomation, listAutomations } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

export async function GET(request: Request) {
  try {
    await staff(request);
    return NextResponse.json({ ok: true, automations: await listAutomations() });
  } catch (error) { return fail(error); }
}

/** New automation: a starter flow, or an imported JSON definition. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    return NextResponse.json({ ok: true, automation: await createAutomation({ name: body.name, definition: body.definition, actorId: actor.id }) });
  } catch (error) { return fail(error); }
}
