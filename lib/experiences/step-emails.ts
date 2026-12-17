import { randomBytes } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { renderTemplatePreview, saveEmailTemplate } from "@/lib/email/templates";
import { startAnchor } from "./schedule";

// One email in a group's schedule, as the preview modal sees it: the template, what it
// looks like, who else uses it, and the actions that change THIS group's schedule
// (customize, remove, add). Editing the shared template itself happens in the editor.

const db = () => createSupabaseAdminClient();
const siteUrl = () => (process.env.NEXT_PUBLIC_SITE_URL ?? "https://michaeljgauthier.com").replace(/\/$/, "");

export type StepEmail = {
  experience: { id: string; name: string };
  step: { stepNumber: number; label: string | null; nextAt: string | null; lastSentAt: string | null; total: number; sent: number; unsent: number };
  template: { id: string; name: string; subject: string; preheader: string | null; status: string; updatedAt: string } | null;
  preview: { subject: string; html: string } | null;
  /** Other groups whose schedule uses the same template (editing the template changes theirs too). */
  sharedWith: { id: string; name: string; unsent: number }[];
  shareUrl: string | null;
};

async function loadExperience(id: string) {
  const { data, error } = await db().from("experiences").select("id,name,start_date,start_time").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Group not found.");
  return data as { id: string; name: string; start_date: string; start_time: string | null };
}

async function loadStep(experienceId: string, stepNumber: number) {
  const { data, error } = await db().from("experience_steps").select("id,step_number,label,email_template_id").eq("experience_id", experienceId).eq("step_number", stepNumber).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("That email isn't in this group's schedule.");
  return data as { id: string; step_number: number; label: string | null; email_template_id: string | null };
}

async function activeShareToken(templateId: string) {
  const { data } = await db().from("email_preview_links").select("token").eq("template_id", templateId).is("revoked_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data?.token ?? null;
}

export async function getStepEmail(experienceId: string, stepNumber: number): Promise<StepEmail> {
  const exp = await loadExperience(experienceId);
  const step = await loadStep(experienceId, stepNumber);
  const { data: events } = await db().from("experience_send_events").select("status,scheduled_at,sent_at").eq("experience_id", experienceId).eq("step_number", stepNumber);
  const list = (events ?? []) as { status: string; scheduled_at: string | null; sent_at: string | null }[];
  const unsentList = list.filter((e) => e.status === "scheduled" || e.status === "paused");
  const times = (vals: (string | null)[]) => vals.filter(Boolean).map((v) => new Date(v as string).getTime());
  const nextAt = times(unsentList.map((e) => e.scheduled_at));
  const lastSent = times(list.map((e) => e.sent_at));

  let template: StepEmail["template"] = null;
  let preview: StepEmail["preview"] = null;
  let sharedWith: StepEmail["sharedWith"] = [];
  let shareUrl: string | null = null;
  if (step.email_template_id) {
    const { data: t } = await db().from("email_templates").select("id,name,subject,preheader,html_body,status,updated_at").eq("id", step.email_template_id).maybeSingle();
    if (t) {
      template = { id: t.id, name: t.name, subject: t.subject, preheader: t.preheader, status: t.status, updatedAt: t.updated_at };
      preview = renderTemplatePreview(t);
      const { data: others }: { data: any[] | null } = await db().from("experience_steps").select("experience_id, experiences(id,name,archived_at)").eq("email_template_id", t.id).neq("experience_id", experienceId);
      const ids = [...new Set((others ?? []).filter((o: any) => o.experiences && !o.experiences.archived_at).map((o: any) => o.experience_id as string))];
      const { data: pending } = ids.length
        ? await db().from("experience_send_events").select("experience_id").in("experience_id", ids).eq("template_id", t.id).in("status", ["scheduled", "paused"])
        : { data: [] as { experience_id: string }[] };
      const unsentBy = new Map<string, number>();
      for (const p of pending ?? []) unsentBy.set(p.experience_id, (unsentBy.get(p.experience_id) ?? 0) + 1);
      sharedWith = ids.map((id) => ({ id, name: (others ?? []).find((o: any) => o.experience_id === id)?.experiences?.name ?? "Group", unsent: unsentBy.get(id) ?? 0 }));
      const token = await activeShareToken(t.id);
      shareUrl = token ? `${siteUrl()}/email-preview/${token}` : null;
    }
  }

  return {
    experience: { id: exp.id, name: exp.name },
    step: {
      stepNumber, label: step.label,
      nextAt: nextAt.length ? new Date(Math.min(...nextAt)).toISOString() : null,
      lastSentAt: lastSent.length ? new Date(Math.max(...lastSent)).toISOString() : null,
      total: list.length, sent: list.filter((e) => e.status === "sent").length, unsent: unsentList.length,
    },
    template, preview, sharedWith, shareUrl,
  };
}

/** Copy a template (as a new, separate template). */
async function copyTemplate(templateId: string, name: string, status: "draft" | "active", actorId: string) {
  const { data: t, error } = await db().from("email_templates").select("*").eq("id", templateId).maybeSingle();
  if (error) throw error;
  if (!t) throw new Error("Email template not found.");
  const suffix = randomBytes(3).toString("hex");
  const copy = await saveEmailTemplate({
    name: name.slice(0, 160),
    slug: `${String(t.slug ?? "template").slice(0, 60)}-${suffix}`,
    subject: t.subject, preheader: t.preheader ?? undefined, htmlBody: t.html_body, textBody: t.text_body ?? undefined,
    category: t.category ?? undefined, status, actorUserId: actorId,
    versionSource: "dashboard", versionNote: `Copied from "${t.name}"`,
  });
  return copy as { id: string; name: string };
}

/** Standalone duplicate (draft) for the user to edit and use elsewhere. Schedule unchanged. */
export async function duplicateStepTemplate(experienceId: string, stepNumber: number, actorId: string) {
  const step = await loadStep(experienceId, stepNumber);
  if (!step.email_template_id) throw new Error("This email has no template to duplicate.");
  const { data: t } = await db().from("email_templates").select("name").eq("id", step.email_template_id).maybeSingle();
  return copyTemplate(step.email_template_id, `${t?.name ?? "Template"} (copy)`, "draft", actorId);
}

/**
 * "Customize for this group": copy the template and point only this group's step — and its
 * not-yet-sent emails — at the copy. Other groups keep the original.
 */
export async function customizeStepForGroup(experienceId: string, stepNumber: number, actorId: string) {
  const exp = await loadExperience(experienceId);
  const step = await loadStep(experienceId, stepNumber);
  if (!step.email_template_id) throw new Error("This email has no template to customize.");
  const { data: t } = await db().from("email_templates").select("name").eq("id", step.email_template_id).maybeSingle();
  const copy = await copyTemplate(step.email_template_id, `${t?.name ?? "Template"} · ${exp.name}`, "active", actorId);
  const { error: stepErr } = await db().from("experience_steps").update({ email_template_id: copy.id }).eq("id", step.id);
  if (stepErr) throw stepErr;
  const { error: evErr } = await db().from("experience_send_events").update({ template_id: copy.id })
    .eq("experience_id", experienceId).eq("step_number", stepNumber).in("status", ["scheduled", "paused"]);
  if (evErr) throw evErr;
  return copy;
}

/**
 * "Remove from this schedule": deletes the step and its unsent emails. Already-sent emails
 * stay as history. With the step gone, re-timing the group or adding people can't bring it back.
 */
export async function removeStepFromSchedule(experienceId: string, stepNumber: number) {
  const step = await loadStep(experienceId, stepNumber);
  const { data: removed, error: evErr } = await db().from("experience_send_events").delete()
    .eq("experience_id", experienceId).eq("step_number", stepNumber).in("status", ["scheduled", "paused", "failed", "skipped"]).select("id");
  if (evErr) throw evErr;
  const { error } = await db().from("experience_steps").delete().eq("id", step.id);
  if (error) throw error;
  return { removedEmails: removed?.length ?? 0 };
}

/**
 * Add an email to an existing group's schedule at a given time. Stored as an offset from the
 * group's start so re-timing the group moves it with the rest. If the group has launched
 * (it has send events), each attendee gets the new email queued.
 */
export async function addStepToSchedule(experienceId: string, input: { templateId: string; at: string; label?: string | null }) {
  const exp = await loadExperience(experienceId);
  const when = new Date(input.at);
  if (Number.isNaN(when.getTime())) throw new Error("Choose a valid date and time.");
  if (when.getTime() < Date.now() - 60_000) throw new Error("Choose a time in the future.");
  const { data: t } = await db().from("email_templates").select("id,name,status").eq("id", input.templateId).maybeSingle();
  if (!t) throw new Error("Email template not found.");
  if (t.status === "archived") throw new Error("That template is archived, so it can't be sent. Pick another or restore it.");

  // Next number after every step AND every leftover event (a removed step's sent history keeps its number).
  const [{ data: steps }, { data: evs }] = await Promise.all([
    db().from("experience_steps").select("step_number").eq("experience_id", experienceId).order("step_number", { ascending: false }).limit(1),
    db().from("experience_send_events").select("step_number").eq("experience_id", experienceId).order("step_number", { ascending: false }).limit(1),
  ]);
  const stepNumber = Math.max(steps?.[0]?.step_number ?? 0, evs?.[0]?.step_number ?? 0) + 1;
  const offsetMinutes = Math.round((when.getTime() - startAnchor(exp.start_date, exp.start_time || "09:00").getTime()) / 60_000);

  const { error: stepErr } = await db().from("experience_steps").insert({
    experience_id: experienceId, step_number: stepNumber, label: input.label?.trim() || t.name,
    email_template_id: t.id, offset_value: offsetMinutes, offset_unit: "minute",
  });
  if (stepErr) throw stepErr;

  const { count: launched } = await db().from("experience_send_events").select("id", { count: "exact", head: true }).eq("experience_id", experienceId);
  let queued = 0;
  if ((launched ?? 0) > 0) {
    const { data: attendees } = await db().from("experience_attendees").select("id").eq("experience_id", experienceId);
    const rows = (attendees ?? []).map((a: { id: string }) => ({
      experience_id: experienceId, attendee_id: a.id, step_number: stepNumber, template_id: t.id,
      status: "scheduled", scheduled_at: when.toISOString(),
    }));
    if (rows.length) {
      const { error } = await db().from("experience_send_events").upsert(rows, { onConflict: "attendee_id,step_number", ignoreDuplicates: true });
      if (error) throw error;
      queued = rows.length;
    }
  }
  return { stepNumber, queued };
}

/** Create (or reuse) the public preview link for a step's template. */
export async function shareStepTemplate(experienceId: string, stepNumber: number, actorId: string) {
  const step = await loadStep(experienceId, stepNumber);
  if (!step.email_template_id) throw new Error("This email has no template to share.");
  let token = await activeShareToken(step.email_template_id);
  if (!token) {
    token = randomBytes(18).toString("base64url");
    const { error } = await db().from("email_preview_links").insert({ token, template_id: step.email_template_id, created_by: actorId });
    if (error) throw error;
  }
  return { url: `${siteUrl()}/email-preview/${token}` };
}

/** Turn off every public preview link for the step's template. */
export async function unshareStepTemplate(experienceId: string, stepNumber: number) {
  const step = await loadStep(experienceId, stepNumber);
  if (!step.email_template_id) return { ok: true };
  const { error } = await db().from("email_preview_links").update({ revoked_at: new Date().toISOString() }).eq("template_id", step.email_template_id).is("revoked_at", null);
  if (error) throw error;
  return { ok: true };
}

/** The public preview page: template rendered with sample data, or null if the link is off. */
export async function getSharedPreview(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const { data: link } = await db().from("email_preview_links").select("template_id,revoked_at").eq("token", token).maybeSingle();
  if (!link || link.revoked_at) return null;
  const { data: t } = await db().from("email_templates").select("name,subject,html_body").eq("id", link.template_id).maybeSingle();
  if (!t) return null;
  return { name: t.name as string, ...renderTemplatePreview(t) };
}
