import { NextResponse } from "next/server";
import { requireUserManager } from "@/lib/user-management/auth";
import { listTemplateVersions } from "@/lib/email/template-versions";

// Version history for one email template (newest first, metadata only).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireUserManager(request, request.headers.get("x-mjg-action-token"));
    const { id } = await params;
    const versions = await listTemplateVersions(id);
    return NextResponse.json({ ok: true, versions });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load versions.";
    const status = message.includes("permission") || message.includes("required") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
