import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { canPublish, flowSchema, layoutFlow, sameFlow, starterFlow, triggerOf, validateFlow, blockDef, type Flow, type Issue } from "./schema";
import { countTriggerSince } from "./watchers";
import { enroll, testRun } from "./runner";

// Automation Canvas data layer (dashboard routes and MCP tools share it). Separate
// from every existing email automation: only the automation_* tables are written.

const db = () => createSupabaseAdminClient();

export type AutomationSummary = {
  id: string; name: string; description: string | null; status: string; trigger: string | null; trigger_label: string | null;
  published_version: number | null; active_people: number; updated_at: string; draft_changed: boolean;
};

function readFlow(raw: unknown, name = "Automation"): Flow {
  const parsed = flowSchema.safeParse(raw);
  return parsed.success ? parsed.data : starterFlow(name);
}

export async function listAutomations(): Promise<AutomationSummary[]> {
  const { data, error } = await db().from("automations").select("id,name,description,status,draft,published_version_id,updated_at,automation_versions!automation_versions_automation_id_fkey(id,version,definition)").is("archived_at", null).order("updated_at", { ascending: false });
  if (error) throw error;
  const ids = (data ?? []).map((a) => a.id);
  const counts = new Map<string, number>();
  if (ids.length) {
    const { data: runs } = await db().from("automation_runs").select("automation_id").in("automation_id", ids).in("status", ["running", "waiting"]).eq("is_test", false);
    for (const r of runs ?? []) counts.set(r.automation_id, (counts.get(r.automation_id) ?? 0) + 1);
  }
  return (data ?? []).map((a: any) => {
    const flow = readFlow(a.draft, a.name);
    const trig = triggerOf(flow);
    const live = (a.automation_versions ?? []).find((v: any) => v.id === a.published_version_id);
    return {
      id: a.id, name: a.name, description: a.description, status: a.status,
      trigger: trig?.type ?? null, trigger_label: trig ? blockDef(trig.type).label : null,
      published_version: live?.version ?? null, active_people: counts.get(a.id) ?? 0, updated_at: a.updated_at,
      draft_changed: live ? !sameFlow(live.definition, a.draft) : true,
    };
  });
}

export type AutomationDetail = {
  id: string; name: string; description: string | null; status: "draft" | "active" | "paused"; enrollment: "once" | "every_time";
  daily_cap: number; draft_rev: number; published_version_id: string | null; created_by: string | null; updated_by: string | null;
  updated_at: string; archived_at: string | null;
  draft: Flow; published: unknown; publishedVersion: number | null;
  versions: { id: string; version: number; note: string | null; published_by: string | null; created_at: string }[];
  issues: Issue[];
};

export async function getAutomation(id: string): Promise<AutomationDetail> {
  const { data: a, error } = await db().from("automations").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!a) throw new Error("Automation not found.");
  const { data: versions } = await db().from("automation_versions").select("id,version,note,published_by,created_at").eq("automation_id", id).order("version", { ascending: false });
  const live = (versions ?? []).find((v) => v.id === a.published_version_id) ?? null;
  let published: unknown = null;
  if (live) published = (await db().from("automation_versions").select("definition").eq("id", live.id).single()).data?.definition ?? null;
  const draft = readFlow(a.draft, a.name);
  return { ...a, draft, published, publishedVersion: live?.version ?? null, versions: versions ?? [], issues: validateFlow(draft).issues };
}

export async function createAutomation(input: { name?: string; definition?: unknown; actorId: string }) {
  let flow: Flow;
  if (input.definition !== undefined && input.definition !== null) {
    const parsed = flowSchema.safeParse(input.definition);
    if (!parsed.success) throw new Error(`That isn't a valid automation: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    flow = parsed.data;
    if (flow.nodes.every((n) => n.pos[0] === 0 && n.pos[1] === 0)) flow = layoutFlow(flow);
  } else flow = starterFlow(input.name?.trim() || "New automation");
  if (input.name?.trim()) flow = { ...flow, name: input.name.trim().slice(0, 80) };
  const { data, error } = await db().from("automations").insert({ name: flow.name, draft: flow, created_by: input.actorId, updated_by: input.actorId }).select("id,name,draft_rev").single();
  if (error) throw error;
  return { ...data, issues: validateFlow(flow).issues };
}

/** Saves the draft if nobody else saved since `rev` (conflict otherwise). Drafts save even with errors. */
export async function saveDraft(id: string, draft: unknown, rev: number | null, actorId: string) {
  const parsed = flowSchema.safeParse(draft);
  if (!parsed.success) throw new Error(`The automation couldn't be read: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  let q = db().from("automations").update({ draft: parsed.data, name: parsed.data.name, updated_by: actorId }).eq("id", id);
  if (rev !== null) q = q.eq("draft_rev", rev);
  const { data, error } = await q.select("draft_rev").maybeSingle();
  if (error) throw error;
  if (!data) return { conflict: true as const };
  return { rev: data.draft_rev as number, issues: validateFlow(parsed.data).issues };
}

export async function updateSettings(id: string, patch: { description?: string | null; enrollment?: string; daily_cap?: number }, actorId: string) {
  const row: Record<string, unknown> = { updated_by: actorId };
  if (patch.description !== undefined) row.description = patch.description;
  if (patch.enrollment === "once" || patch.enrollment === "every_time") row.enrollment = patch.enrollment;
  if (typeof patch.daily_cap === "number") row.daily_cap = Math.max(1, Math.min(5000, Math.round(patch.daily_cap)));
  const { error } = await db().from("automations").update(row).eq("id", id);
  if (error) throw error;
}

/** What publishing would do, for the dashboard dialog and the MCP preview. */
export async function publishPreview(id: string, backfillDays = 0) {
  const a = await getAutomation(id);
  const trig = triggerOf(a.draft);
  const since = new Date(Date.now() - Math.max(0, backfillDays) * 86400000).toISOString();
  const backfill = trig && backfillDays > 0 ? await countTriggerSince(trig.type, trig.config as Record<string, unknown>, since) : 0;
  const errors = a.issues.filter((i) => i.level === "error");
  return {
    name: a.name, next_version: (a.versions[0]?.version ?? 0) + 1, status_after: a.status === "paused" ? "paused" : "active",
    trigger: trig ? blockDef(trig.type).label : null, blocks: a.draft.nodes.length,
    errors: errors.map((e) => e.message), warnings: a.issues.filter((i) => i.level === "warning").map((i) => i.message),
    backfill_days: backfillDays, people_from_backfill: backfill,
    note: backfillDays > 0
      ? `${backfill} people from the last ${backfillDays} days will enter now; after that, new people as the trigger happens.`
      : "Only people who trigger it from now on will enter (no one from before).",
  };
}

export async function publishAutomation(id: string, opts: { note?: string; backfillDays?: number; actorId: string }) {
  const a = await getAutomation(id);
  if (!canPublish(a.issues)) throw new Error(`Fix these first: ${a.issues.filter((i) => i.level === "error").map((i) => i.message).slice(0, 5).join(" ")}`);
  const trig = triggerOf(a.draft)!;
  const { data: version, error } = await db().rpc("automation_publish", { p_automation: id, p_note: opts.note ?? "", p_actor: opts.actorId });
  if (error) throw error;
  if (a.status === "draft") await db().from("automations").update({ status: "active" }).eq("id", id);
  // Start the trigger watcher at "now" (or N days back, when asked) whenever the trigger is new or changed.
  const { data: cursor } = await db().from("automation_watch_cursors").select("trigger_type").eq("automation_id", id).maybeSingle();
  const backfill = Math.max(0, Math.min(90, opts.backfillDays ?? 0));
  if (!cursor || cursor.trigger_type !== trig.type || backfill > 0) {
    // Start from the DATABASE clock (the new version's created_at), not this server's clock:
    // trigger rows are stamped by the database, so any drift here would silently skip people.
    const { data: live } = await db().from("automation_versions").select("created_at").eq("automation_id", id).order("version", { ascending: false }).limit(1).maybeSingle();
    const dbNow = Date.parse(live?.created_at ?? "") || Date.now();
    const { error: cursorError } = await db().from("automation_watch_cursors").upsert({ automation_id: id, trigger_type: trig.type, last_seen_at: new Date(dbNow - backfill * 86400000).toISOString(), updated_at: new Date().toISOString() });
    if (cursorError) throw cursorError;
  }
  return { version: (version as any)?.version ?? null, status: a.status === "draft" ? "active" : a.status };
}

export async function rollbackAutomation(id: string, versionId: string, actorId: string) {
  const { data, error } = await db().rpc("automation_rollback", { p_automation: id, p_version: versionId, p_actor: actorId });
  if (error) throw error;
  return { version: (data as any)?.version ?? null };
}

export async function setAutomationStatus(id: string, status: "active" | "paused", actorId: string) {
  const a = await getAutomation(id);
  if (status === "active" && !a.published_version_id) throw new Error("Publish the automation before turning it on.");
  const { error } = await db().from("automations").update({ status, updated_by: actorId }).eq("id", id);
  if (error) throw error;
  return { status };
}

export async function archiveAutomation(id: string, actorId: string) {
  const { error } = await db().from("automations").update({ archived_at: new Date().toISOString(), status: "paused", updated_by: actorId }).eq("id", id);
  if (error) throw error;
  await db().from("automation_runs").update({ status: "cancelled", finished_at: new Date().toISOString() }).eq("automation_id", id).in("status", ["running", "waiting"]);
}

export async function listRuns(id: string, opts: { limit?: number; includeTests?: boolean } = {}) {
  let q = db().from("automation_runs").select("id,subject,status,current_node,resume_at,is_test,error,started_at,finished_at,automation_run_steps(seq,node_id,node_type,output,data,created_at)")
    .eq("automation_id", id).order("started_at", { ascending: false }).limit(Math.min(opts.limit ?? 50, 200));
  if (!opts.includeTests) q = q.eq("is_test", false);
  const { data, error } = await q;
  if (error) throw error;
  const runs = (data ?? []).map((r: any) => ({ ...r, steps: (r.automation_run_steps ?? []).sort((x: any, y: any) => x.seq - y.seq), automation_run_steps: undefined }));

  // Opens / clicks / bounces for each sent email, from the Resend webhook (email_events, by message id).
  const ids = [...new Set(runs.flatMap((r: any) => r.steps.map((st: any) => st.data?.message_id).filter(Boolean)))] as string[];
  if (ids.length) {
    const { data: events } = await db().from("email_events").select("message_id,type,created_at,payload").in("message_id", ids).in("type", ["email.delivered", "email.opened", "email.clicked", "email.bounced", "email.complained"]).order("created_at");
    const byMsg = new Map<string, any>();
    for (const e of (events ?? []) as any[]) {
      const t = byMsg.get(e.message_id) ?? { delivered_at: null, opened_at: null, opens: 0, clicked_at: null, clicks: 0, links: [] as string[], bounced: false, complained: false };
      if (e.type === "email.delivered") t.delivered_at ??= e.created_at;
      if (e.type === "email.opened") { t.opened_at ??= e.created_at; t.opens++; }
      if (e.type === "email.clicked") {
        t.clicked_at ??= e.created_at; t.clicks++;
        const link = e.payload?.data?.click?.link;
        if (link && !t.links.includes(link)) t.links.push(link);
      }
      if (e.type === "email.bounced") t.bounced = true;
      if (e.type === "email.complained") t.complained = true;
      byMsg.set(e.message_id, t);
    }
    for (const r of runs as any[]) for (const st of r.steps) {
      const m = st.data?.message_id;
      if (m) st.tracking = byMsg.get(m) ?? null;
    }
  }
  return runs;
}

export async function cancelRun(automationId: string, runId: string) {
  const { error } = await db().from("automation_runs").update({ status: "cancelled", resume_at: null, finished_at: new Date().toISOString() }).eq("id", runId).eq("automation_id", automationId).in("status", ["running", "waiting"]);
  if (error) throw error;
}

async function automationRow(id: string) {
  const { data, error } = await db().from("automations").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Automation not found.");
  return data;
}

/** Plays the current draft for one staff address: emails go to that address with [Test]; waits are skipped. */
export async function runTest(id: string, to: string, actorId: string, sampleFirstName?: string) {
  const { data: staff } = await db().from("profiles").select("email").in("role", ["super_admin", "admin"]).eq("status", "active");
  const allowed = new Set((staff ?? []).map((p) => String(p.email).toLowerCase()));
  if (!allowed.has(to.trim().toLowerCase())) throw new Error("Test runs can only go to a Super Admin or Admin email address.");
  const a = await automationRow(id);
  const draft = readFlow(a.draft, a.name);
  const errors = validateFlow(draft).issues.filter((i) => i.level === "error");
  if (errors.length) throw new Error(`Fix these first: ${errors.map((e) => e.message).slice(0, 3).join(" ")}`);
  const runId = await testRun({ ...a, updated_by: a.updated_by ?? actorId }, draft, to.trim().toLowerCase(), { first_name: sampleFirstName ?? null });
  const runs = await listRuns(id, { includeTests: true, limit: 5 });
  return runs.find((r) => r.id === runId) ?? { id: runId };
}

/** Adds one person to a live automation by hand (any trigger type). */
export async function enrollPerson(id: string, person: { email: string; first_name?: string; phone?: string }, actorId: string) {
  const a = await automationRow(id);
  if (!a.published_version_id) throw new Error("Publish the automation first.");
  if (a.status !== "active") throw new Error("Turn the automation on first.");
  return enroll(a, a.published_version_id, {
    subject: { email: person.email, first_name: person.first_name ?? null, phone: person.phone ?? null },
    ref: null, data: { added_by: actorId },
  }, "trigger.manual");
}

/** Choices for the studio's pickers: existing templates (read-only), tags, form types and offer keys. */
export async function builderOptions() {
  const [templates, tags, forms, offers, staff] = await Promise.all([
    db().from("email_templates").select("id,name,status").order("name"),
    db().from("tags").select("name").is("deleted_at", null).order("name"),
    db().from("form_submissions").select("form_type").order("created_at", { ascending: false }).limit(2000),
    db().from("steward_orders").select("offer_key").limit(2000),
    // Test runs may only go to these addresses (see runTest).
    db().from("profiles").select("email,first_name,last_name").in("role", ["super_admin", "admin"]).eq("status", "active").order("first_name"),
  ]);
  const distinct = (rows: any[] | null, key: string) => [...new Set((rows ?? []).map((r) => r[key]).filter(Boolean) as string[])].sort();
  return {
    templates: (templates.data ?? []).map((t) => ({ id: t.id as string, name: t.name as string, status: t.status as string })),
    tags: distinct(tags.data, "name"),
    formTypes: distinct(forms.data, "form_type"),
    offerKeys: distinct(offers.data, "offer_key"),
    staff: (staff.data ?? []).filter((p) => p.email).map((p) => ({
      email: String(p.email).toLowerCase(), first_name: (p.first_name as string | null) ?? null,
      name: [p.first_name, p.last_name].filter(Boolean).join(" ") || String(p.email),
    })),
  };
}
