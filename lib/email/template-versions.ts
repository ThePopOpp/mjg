import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { saveEmailTemplate } from "@/lib/email/templates";
import { TRACKED_FIELDS, changedFields, type TemplateSnapshot } from "@/lib/email/template-versions-core";

export { describeVersion, sourceLabel, changedFields, TRACKED_FIELDS } from "@/lib/email/template-versions-core";

// Version history for email templates (migration 202612160161). Every successful
// save records a snapshot here. Recording is best-effort: it never throws, so a
// history problem can never stop a template from saving.

export type TemplateVersionMeta = {
  id: string;
  template_id: string;
  version_number: number;
  subject: string | null;
  status: string | null;
  changed_fields: string[];
  source: string;
  note: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string;
};

const META_COLUMNS = "id,template_id,version_number,subject,status,changed_fields,source,note,actor_id,created_at";

/** Record the template's current state as a new version, if anything tracked changed. Never throws. */
export async function recordTemplateVersion(
  row: Record<string, any> | null | undefined,
  opts: { source?: string; note?: string | null; actorId?: string | null } = {},
): Promise<number | null> {
  if (!row?.id) return null;
  try {
    const supabase = createSupabaseAdminClient();
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: latest } = await supabase
        .from("email_template_versions")
        .select("version_number," + TRACKED_FIELDS.join(","))
        .eq("template_id", row.id)
        .order("version_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      const prev = (latest ?? null) as (TemplateSnapshot & { version_number: number }) | null;
      const changed = changedFields(prev, row as TemplateSnapshot);
      if (prev && !changed.length) return prev.version_number;

      const next = (prev?.version_number ?? 0) + 1;
      const snapshot: Record<string, unknown> = {};
      for (const f of TRACKED_FIELDS) snapshot[f] = row[f] ?? null;
      const { error } = await supabase.from("email_template_versions").insert({
        template_id: row.id,
        version_number: next,
        ...snapshot,
        changed_fields: prev ? changed : [],
        source: opts.source || "other",
        note: opts.note ?? (prev ? null : "Created"),
        actor_id: opts.actorId ?? row.updated_by ?? null,
      });
      if (!error) return next;
      if (error.code !== "23505") throw error; // not a version-number race
    }
  } catch (error) {
    console.error("[email-template-versions] could not record version", error);
  }
  return null;
}

export async function listTemplateVersions(templateId: string, limit = 100): Promise<TemplateVersionMeta[]> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("email_template_versions")
    .select(META_COLUMNS)
    .eq("template_id", templateId)
    .order("version_number", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));
  if (error) throw error;
  const rows = (data ?? []) as any[];
  const actorIds = [...new Set(rows.map((r) => r.actor_id).filter(Boolean))];
  const names = new Map<string, string>();
  if (actorIds.length) {
    const { data: people } = await supabase.from("profiles").select("id,full_name,email").in("id", actorIds);
    for (const p of people ?? []) names.set(p.id, p.full_name || p.email || "");
  }
  return rows.map((r) => ({ ...r, changed_fields: r.changed_fields ?? [], actor_name: r.actor_id ? names.get(r.actor_id) ?? null : null }));
}

export async function getTemplateVersion(templateId: string, versionId: string) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("email_template_versions")
    .select("*")
    .eq("template_id", templateId)
    .eq("id", versionId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Version not found.");
  return data;
}

/** Latest version number for each of the given templates (for list badges and the editor chip). */
export async function latestVersionNumbers(templateIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!templateIds.length) return out;
  const { data } = await createSupabaseAdminClient()
    .from("email_template_versions")
    .select("template_id,version_number")
    .in("template_id", templateIds)
    .order("version_number", { ascending: false });
  for (const r of data ?? []) if (!out.has(r.template_id)) out.set(r.template_id, r.version_number);
  return out;
}

/**
 * Put an old version back as the current template. This is a normal save, so it is
 * live immediately and is itself recorded as a new version (restores can be undone).
 */
export async function restoreTemplateVersion(templateId: string, versionId: string, actorId: string, source = "restore") {
  const version = await getTemplateVersion(templateId, versionId);
  const template = await saveEmailTemplate({
    id: templateId,
    name: version.name,
    subject: version.subject,
    preheader: version.preheader ?? undefined,
    htmlBody: version.html_body,
    textBody: version.text_body ?? undefined,
    category: version.category ?? undefined,
    status: version.status ?? undefined,
    actorUserId: actorId,
    versionSource: source,
    versionNote: `Restored from v${version.version_number}`,
  });
  return { template, restoredFrom: version.version_number };
}
