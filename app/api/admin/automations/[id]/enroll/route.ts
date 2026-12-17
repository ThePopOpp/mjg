import { NextResponse } from "next/server";
import { enrollPerson } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

/** Add one person to a live automation by hand. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await staff(request, body);
    if (!body.email) return NextResponse.json({ error: "email is required." }, { status: 400 });
    return NextResponse.json({ ok: true, ...(await enrollPerson((await params).id, { email: body.email, first_name: body.first_name, phone: body.phone }, actor.id)) });
  } catch (error) { return fail(error); }
}
