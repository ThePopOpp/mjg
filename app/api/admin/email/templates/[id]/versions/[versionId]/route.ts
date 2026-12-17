import { NextResponse } from "next/server";
import { requireUserManager } from "@/lib/user-management/auth";
import { getTemplateVersion } from "@/lib/email/template-versions";

// Full content of one saved version.
export async function GET(request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  try {
    await requireUserManager(request, request.headers.get("x-mjg-action-token"));
    const { id, versionId } = await params;
    const version = await getTemplateVersion(id, versionId);
    return NextResponse.json({ ok: true, version });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load that version.";
    const status = message === "Version not found." ? 404 : message.includes("permission") || message.includes("required") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
