import { NextResponse } from "next/server";
import { requireExperienceManager } from "@/lib/user-management/auth";
import { sendTemplateEmail } from "@/lib/email/templates";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  addStepToSchedule, customizeStepForGroup, duplicateStepTemplate, getStepEmail,
  removeStepFromSchedule, shareStepTemplate, unshareStepTemplate,
} from "@/lib/experiences/step-emails";

export const dynamic = "force-dynamic";

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  const status = /permission|profile required|sign in|not authenticated/i.test(message) ? 403 : /not found|isn't in this/i.test(message) ? 404 : 400;
  return NextResponse.json({ error: message }, { status });
}

const stepOf = (v: unknown) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) throw new Error("Which email? A step number is required.");
  return n;
};

/** One email in this group's schedule: template, rendered preview, who else uses it. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireExperienceManager(request);
    const url = new URL(request.url);
    if (url.searchParams.get("options")) {
      // Pickers: templates that can be sent (for "Add email") and staff (for tests).
      const db = createSupabaseAdminClient();
      const [{ data: templates }, { data: staff }, { data: mine }] = await Promise.all([
        db.from("email_templates").select("id,name,category,status").neq("status", "archived").order("name"),
        db.from("profiles").select("email,first_name,last_name").in("role", ["super_admin", "admin"]).eq("status", "active").order("first_name"),
        db.from("profiles").select("first_name").eq("id", actor.id).maybeSingle(),
      ]);
      return NextResponse.json({
        me: { email: String(actor.email ?? "").toLowerCase(), first_name: mine?.first_name ?? null },
        templates: templates ?? [],
        staff: (staff ?? []).filter((s: any) => s.email).map((s: any) => ({ email: String(s.email).toLowerCase(), first_name: s.first_name ?? null, name: [s.first_name, s.last_name].filter(Boolean).join(" ") })),
      });
    }
    return NextResponse.json(await getStepEmail((await params).id, stepOf(url.searchParams.get("step"))));
  } catch (error) { return fail(error); }
}

/** Actions from the schedule email modal. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = await request.json().catch(() => ({}));
    const actor = await requireExperienceManager(request, body.actionToken);
    const id = (await params).id;
    switch (String(body.action)) {
      case "add":
        if (!body.templateId) throw new Error("Choose an email template.");
        return NextResponse.json(await addStepToSchedule(id, { templateId: String(body.templateId), at: String(body.at ?? ""), label: body.label ?? null }));
      case "customize":
        return NextResponse.json(await customizeStepForGroup(id, stepOf(body.step), actor.id));
      case "duplicate":
        return NextResponse.json(await duplicateStepTemplate(id, stepOf(body.step), actor.id));
      case "remove":
        return NextResponse.json(await removeStepFromSchedule(id, stepOf(body.step)));
      case "share":
        return NextResponse.json(await shareStepTemplate(id, stepOf(body.step), actor.id));
      case "unshare":
        return NextResponse.json(await unshareStepTemplate(id, stepOf(body.step)));
      case "test": {
        // Tests go to staff only: the signed-in person or another active admin.
        const to = String(body.to ?? actor.email ?? "").trim().toLowerCase();
        const { data: staff } = await createSupabaseAdminClient().from("profiles").select("email").in("role", ["super_admin", "admin"]).eq("status", "active");
        if (!(staff ?? []).some((s: { email: string | null }) => s.email?.toLowerCase() === to)) throw new Error("Tests can only go to an active admin's email.");
        const email = await getStepEmail(id, stepOf(body.step));
        if (!email.template) throw new Error("This email has no template.");
        const { data: me } = await createSupabaseAdminClient().from("profiles").select("first_name").eq("id", actor.id).maybeSingle();
        const firstName = String(body.firstName ?? me?.first_name ?? "Friend");
        const result = await sendTemplateEmail({
          templateId: email.template.id, subjectPrefix: "[Test] ", actorUserId: actor.id,
          recipient: { email: to, first_name: firstName, full_name: firstName },
        });
        if (result?.skipped) throw new Error(result.reason ?? "Email isn't configured, so no test was sent.");
        return NextResponse.json({ ok: true, to });
      }
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) { return fail(error); }
}
