import { NextResponse } from "next/server";
import { requireUserManager } from "@/lib/user-management/auth";
import { restoreTemplateVersion } from "@/lib/email/template-versions";

// Make an old version the current template again. Live immediately, and recorded
// as a new version itself, so a restore can be undone the same way.
export async function POST(request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await requireUserManager(request, body.actionToken ?? request.headers.get("x-mjg-action-token"));
    const { id, versionId } = await params;
    const result = await restoreTemplateVersion(id, versionId, actor.id);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not restore that version.";
    const status = message === "Version not found." ? 404 : message.includes("permission") || message.includes("required") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
