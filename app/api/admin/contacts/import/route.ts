import { NextResponse } from "next/server";
import { requireParticipantManager } from "@/lib/user-management/auth";
import { describePlan, planFromCsv, saveImport } from "@/lib/contacts/import";
import { slugTag } from "@/lib/contacts/import-plan";

// Contacts → Import CSV. Always previewed first (dryRun), then saved with the
// same plan rules: one contact per email, existing details never overwritten,
// nobody re-subscribed, opt-outs suppressed. See lib/contacts/import-plan.ts.

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const actionToken = String(formData.get("actionToken") ?? "");
    const actor = await requireParticipantManager(request, actionToken);

    const file = formData.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file provided." }, { status: 400 });
    if (file.size > 5 * 1024 * 1024) return NextResponse.json({ error: "That file is larger than 5 MB." }, { status: 400 });

    const contactType = String(formData.get("type") ?? "contact") === "lead" ? "lead" : "contact";
    const sourceTag = slugTag(String(formData.get("sourceTag") ?? ""));
    const sourceLabel = String(formData.get("sourceLabel") ?? "").trim().slice(0, 120) || sourceTag;
    const dryRun = String(formData.get("dryRun") ?? "true") !== "false";
    if (!sourceTag) return NextResponse.json({ error: "Add a source tag (e.g. tifp) so these contacts can be found later." }, { status: 400 });

    const { plan, mapped, ignored } = await planFromCsv(await file.text(), { sourceTag });
    const report = describePlan(plan, { mapped, ignored });
    if (dryRun) return NextResponse.json({ dryRun: true, ...report });

    const saved = await saveImport(plan, { sourceTag, sourceLabel, contactType, actorId: actor.id });
    return NextResponse.json({ dryRun: false, ...report, saved });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Import failed.";
    return NextResponse.json({ error: msg }, { status: msg.includes("required") || msg.includes("permission") ? 403 : 400 });
  }
}
