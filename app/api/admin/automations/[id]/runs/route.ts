import { NextResponse } from "next/server";
import { cancelRun, listRuns } from "@/lib/automations/server";
import { fail, staff } from "@/lib/automations/http";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    await staff(request);
    const tests = new URL(request.url).searchParams.get("tests") === "1";
    return NextResponse.json({ ok: true, runs: await listRuns((await params).id, { includeTests: tests, limit: 100 }) });
  } catch (error) { return fail(error); }
}

/** Take one person out of the automation. */
export async function POST(request: Request, { params }: Ctx) {
  try {
    const body = await request.json().catch(() => ({}));
    await staff(request, body);
    if (!body.runId) return NextResponse.json({ error: "runId is required." }, { status: 400 });
    await cancelRun((await params).id, body.runId);
    return NextResponse.json({ ok: true });
  } catch (error) { return fail(error); }
}
