import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sendTemplateEmail } from "@/lib/email/templates";
import { sendSmtpEmail } from "@/lib/email/smtp";
import { suppressedEmails } from "@/lib/email/suppression";
import { checkSmsConsent, sendOneSms } from "@/lib/sms/outbound";
import { blockDef, flowSchema, triggerOf, type ConditionRule, type Flow, type FlowNode } from "./schema";
import { addDelay, conditionOutput, nextLocalTime, quietUntil, render, startOfLocalDay, type RunVars, type Subject } from "./eval";
import { WATCHERS, type TriggerEvent } from "./watchers";

// Runs automations, one run per person. Ported from Echo's call-flow runner, but
// server-only with WAIT blocks: a wait parks the run (status waiting + resume_at) and
// the cron (run-due) picks it up again. Existing templates are sent with the existing,
// unchanged sendTemplateEmail; this file adds the canvas's own guardrails around it
// (suppression list, opt-outs, daily cap, SMS consent and quiet hours).

const MAX_HOPS = 25;
const db = () => createSupabaseAdminClient();

type AutomationRow = {
  id: string; name: string; status: string; enrollment: "once" | "every_time"; daily_cap: number;
  created_by: string | null; updated_by: string | null; published_version_id: string | null;
};
type RunRow = {
  id: string; automation_id: string; version_id: string | null; definition: unknown; subject_key: string; subject: Subject;
  trigger_type: string; vars: RunVars; current_node: string | null; status: string; is_test: boolean;
};

export function subjectKey(s: Subject): string | null {
  if (s.email) return `email:${s.email.trim().toLowerCase()}`;
  if (s.participant_id) return `participant:${s.participant_id}`;
  if (s.profile_id) return `profile:${s.profile_id}`;
  if (s.contact_id) return `contact:${s.contact_id}`;
  if (s.phone) return `phone:${s.phone.replace(/\D/g, "")}`;
  return null;
}

/** Fills in what we can find about a person from their email (participant, account, contact). */
export async function enrichSubject(input: Subject): Promise<Subject> {
  const s: Subject = { ...input, email: input.email?.trim().toLowerCase() || null };
  if (!s.email && !s.participant_id && !s.profile_id && !s.contact_id) return s;
  // Look a record up by the id the trigger gave us, otherwise by email — so a signed-in
  // person's phone and name are still found when the trigger only carried their id.
  const find = (table: "participants" | "profiles" | "contacts", cols: string, givenId: string | null | undefined) => {
    if (givenId) return db().from(table).select(cols).eq("id", givenId).maybeSingle();
    if (!s.email) return Promise.resolve({ data: null });
    let q = db().from(table).select(cols).ilike("email", s.email);
    if (table !== "profiles") q = q.is("deleted_at", null);
    return q.limit(1).maybeSingle();
  };
  const [participant, profile, contact] = await Promise.all([
    find("participants", "id,first_name,last_name,phone", s.participant_id),
    find("profiles", "id,first_name,last_name,full_name,phone", s.profile_id),
    find("contacts", "id,first_name,last_name,phone", s.contact_id),
  ]);
  const p: any = participant.data, pr: any = profile.data, c: any = contact.data;
  return {
    ...s,
    participant_id: s.participant_id ?? p?.id ?? null,
    profile_id: s.profile_id ?? pr?.id ?? null,
    contact_id: s.contact_id ?? c?.id ?? null,
    first_name: s.first_name || p?.first_name || pr?.first_name || String(pr?.full_name ?? "").split(/\s+/)[0] || c?.first_name || null,
    last_name: s.last_name || p?.last_name || pr?.last_name || c?.last_name || null,
    phone: s.phone || p?.phone || pr?.phone || c?.phone || null,
  };
}

async function tagsOf(s: Subject): Promise<string[]> {
  const out = new Set<string>();
  if (s.participant_id) {
    const { data } = await db().from("participant_tags").select("tags(name)").eq("participant_id", s.participant_id);
    for (const r of (data ?? []) as any[]) if (r.tags?.name) out.add(r.tags.name);
  }
  if (s.contact_id) {
    const { data } = await db().from("contacts").select("tags").eq("id", s.contact_id).maybeSingle();
    for (const t of (data?.tags ?? []) as string[]) out.add(t);
  }
  return [...out];
}

/** Can this person get marketing/automation email? Suppression list + every opt-out we hold. */
export async function emailAllowed(s: Subject): Promise<{ ok: boolean; reason?: string }> {
  if (!s.email) return { ok: false, reason: "No email address" };
  const suppressed = await suppressedEmails([s.email]);
  if (suppressed.size) return { ok: false, reason: `On the suppression list (${[...suppressed.values()][0]})` };
  const out = (r: any) => r && (r.email_opt_in === false || r.email_opt_out_at);
  const [p, pr, c] = await Promise.all([
    db().from("participants").select("email_opt_in,email_opt_out_at").ilike("email", s.email).is("deleted_at", null),
    db().from("profiles").select("email_opt_in,email_opt_out_at").ilike("email", s.email),
    db().from("contacts").select("email_opt_in,email_opt_out_at").ilike("email", s.email).is("deleted_at", null),
  ]);
  if ([...(p.data ?? []), ...(pr.data ?? []), ...(c.data ?? [])].some(out)) return { ok: false, reason: "Opted out of email" };
  return { ok: true };
}

async function sentToday(automationId: string, tz: string): Promise<number> {
  const { count } = await db()
    .from("automation_run_steps")
    .select("id, automation_runs!inner(automation_id,is_test)", { count: "exact", head: true })
    .eq("automation_runs.automation_id", automationId)
    .eq("automation_runs.is_test", false)
    .in("node_type", ["email.send", "sms.send"])
    .eq("output", "sent")
    .gte("created_at", startOfLocalDay(new Date(), tz).toISOString());
  return count ?? 0;
}

type StepResult =
  | { kind: "go"; out: string; data?: Record<string, unknown> }
  | { kind: "wait"; out: string; until: Date; data?: Record<string, unknown> }
  /** Come back to this same block later (quiet hours, daily cap). */
  | { kind: "retry"; until: Date; data?: Record<string, unknown> }
  | { kind: "end" };

async function execute(node: FlowNode, flow: Flow, run: RunRow, automation: AutomationRow, testTo: string | null): Promise<StepResult> {
  const now = new Date();
  const tz = flow.settings.timezone;
  const cfg = node.config as Record<string, any>;
  const actor = automation.updated_by ?? automation.created_by;

  if (blockDef(node.type).trigger) return { kind: "go", out: "next" };

  switch (node.type) {
    case "end":
      return { kind: "end" };

    case "wait": {
      const until = addDelay(now, Number(cfg.amount), cfg.unit);
      return run.is_test ? { kind: "go", out: "next", data: { test: true, would_wait_until: until.toISOString() } } : { kind: "wait", out: "next", until, data: { until: until.toISOString() } };
    }
    case "wait_until": {
      const until = nextLocalTime(now, tz, cfg.time, cfg.days ?? []);
      return run.is_test ? { kind: "go", out: "next", data: { test: true, would_wait_until: until.toISOString() } } : { kind: "wait", out: "next", until, data: { until: until.toISOString() } };
    }

    case "condition": {
      const vars: RunVars = { ...run.vars, tags: await tagsOf(run.subject) };
      const rules = (cfg.rules ?? []) as ConditionRule[];
      if (rules.some((r) => r.kind === "email_ok")) vars.emailOk = (await emailAllowed(run.subject)).ok;
      if (rules.some((r) => r.kind === "sms_ok")) vars.smsOk = run.subject.phone ? (await checkSmsConsent(run.subject.phone, { strict: true })).allowed : false;
      return { kind: "go", out: conditionOutput(rules, vars), data: { tags: vars.tags } };
    }

    case "email.send": {
      const to = testTo ?? run.subject.email;
      if (!to) return { kind: "go", out: "skipped", data: { reason: "No email address" } };
      if (!run.is_test) {
        const allowed = await emailAllowed(run.subject);
        if (!allowed.ok) return { kind: "go", out: "skipped", data: { reason: allowed.reason } };
        if ((await sentToday(automation.id, tz)) >= automation.daily_cap) {
          return { kind: "retry", until: new Date(now.getTime() + 3600000), data: { reason: "Daily send limit reached" } };
        }
      }
      try {
        const result = await sendTemplateEmail({
          templateId: cfg.templateId,
          recipient: {
            email: to,
            first_name: run.subject.first_name, last_name: run.subject.last_name, phone: run.subject.phone,
            participant_id: run.is_test ? null : run.subject.participant_id, profile_id: run.is_test ? null : run.subject.profile_id,
          },
          actorUserId: actor ?? undefined,
          subjectPrefix: run.is_test ? "[Test] " : undefined,
        });
        return { kind: "go", out: result.skipped ? "skipped" : "sent", data: { to, message_id: result.messageId ?? null, reason: result.reason ?? null } };
      } catch (error) {
        return { kind: "go", out: "failed", data: { to, error: error instanceof Error ? error.message : String(error) } };
      }
    }

    case "sms.send": {
      const body = render(String(cfg.text ?? ""), run.vars);
      if (run.is_test) return { kind: "go", out: "sent", data: { test: true, not_sent: true, text: body } };
      const phone = run.subject.phone;
      if (!phone) return { kind: "go", out: "blocked", data: { reason: "No phone number" } };
      const quiet = quietUntil(now, tz, flow.settings.quietStart, flow.settings.quietEnd);
      if (quiet) return { kind: "retry", until: quiet, data: { reason: "Quiet hours" } };
      const consent = await checkSmsConsent(phone, { strict: true });
      if (!consent.allowed) return { kind: "go", out: "blocked", data: { reason: consent.reason } };
      if ((await sentToday(automation.id, tz)) >= automation.daily_cap) {
        return { kind: "retry", until: new Date(now.getTime() + 3600000), data: { reason: "Daily send limit reached" } };
      }
      if (!actor) return { kind: "go", out: "failed", data: { reason: "The automation has no owner to send as" } };
      try {
        await sendOneSms({
          to: phone, body, actorId: actor, strict: true,
          recipientType: run.subject.participant_id ? "participant" : run.subject.profile_id ? "profile" : "manual",
          recipientId: run.subject.participant_id ?? run.subject.profile_id ?? null,
        } as any);
        return { kind: "go", out: "sent", data: { to: phone, text: body } };
      } catch (error: any) {
        if (error?.skipped) return { kind: "go", out: "blocked", data: { reason: error.message } };
        return { kind: "go", out: "failed", data: { error: error instanceof Error ? error.message : String(error) } };
      }
    }

    case "notify.staff": {
      const message = render(String(cfg.message ?? ""), run.vars);
      const title = `${run.is_test ? "[Test] " : ""}Automation: ${automation.name}`;
      await db().from("notifications").insert({
        type: "automation", title, message, participant_id: run.is_test ? null : run.subject.participant_id ?? null,
        destination: "dashboard", status: "queued", metadata: { automation_id: automation.id, run_id: run.id, email: run.subject.email ?? null },
      });
      if (cfg.email) await sendSmtpEmail({ to: cfg.email, subject: title, text: message, html: `<p>${message.replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch]!)}</p>` }).catch(() => null);
      return { kind: "go", out: "next", data: { message } };
    }

    case "tag.add":
    case "tag.remove": {
      const name = String(cfg.tag ?? "").trim();
      if (run.is_test) return { kind: "go", out: "next", data: { test: true, not_applied: true, tag: name } };
      const adding = node.type === "tag.add";
      if (run.subject.participant_id) {
        let { data: tag } = await db().from("tags").select("id").ilike("name", name).is("deleted_at", null).limit(1).maybeSingle();
        if (!tag && adding) ({ data: tag } = await db().from("tags").insert({ name, category: "automation" }).select("id").single());
        if (tag) {
          if (adding) await db().from("participant_tags").upsert({ participant_id: run.subject.participant_id, tag_id: tag.id }, { onConflict: "participant_id,tag_id", ignoreDuplicates: true });
          else await db().from("participant_tags").delete().eq("participant_id", run.subject.participant_id).eq("tag_id", tag.id);
        }
      }
      if (run.subject.contact_id) {
        const { data: c } = await db().from("contacts").select("tags").eq("id", run.subject.contact_id).maybeSingle();
        const tags = new Set<string>((c?.tags ?? []) as string[]);
        if (adding) tags.add(name); else for (const t of [...tags]) if (t.toLowerCase() === name.toLowerCase()) tags.delete(t);
        await db().from("contacts").update({ tags: [...tags] }).eq("id", run.subject.contact_id);
      }
      return { kind: "go", out: "next", data: { tag: name, participant: Boolean(run.subject.participant_id), contact: Boolean(run.subject.contact_id) } };
    }
  }
  return { kind: "go", out: "next" };
}

async function logStep(runId: string, seq: number, node: FlowNode, output: string | null, data: Record<string, unknown> = {}) {
  await db().from("automation_run_steps").insert({ run_id: runId, seq, node_id: node.id, node_type: node.type, output, data });
}

async function nextSeq(runId: string): Promise<number> {
  const { data } = await db().from("automation_run_steps").select("seq").eq("run_id", runId).order("seq", { ascending: false }).limit(1).maybeSingle();
  return (data?.seq ?? 0) + 1;
}

async function loadDefinition(run: RunRow): Promise<Flow | null> {
  let def: unknown = run.definition;
  if (!def && run.version_id) {
    const { data } = await db().from("automation_versions").select("definition").eq("id", run.version_id).maybeSingle();
    def = data?.definition;
  }
  const parsed = flowSchema.safeParse(def);
  return parsed.success ? parsed.data : null;
}

/** Moves one run forward until it waits, ends, or hits the hop limit. */
export async function advance(run: RunRow, automation: AutomationRow, opts: { testTo?: string | null } = {}) {
  const flow = await loadDefinition(run);
  const finish = (status: "completed" | "failed", error?: string) =>
    db().from("automation_runs").update({ status, error: error ?? null, current_node: null, resume_at: null, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
  if (!flow) return finish("failed", "The automation's flow could not be read.");

  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  let nodeId: string | null = run.current_node ?? flow.start;
  let seq = await nextSeq(run.id);
  const vars: RunVars = { subject: run.subject, trigger: run.vars?.trigger ?? {}, steps: { ...(run.vars?.steps ?? {}) } };

  for (let hop = 0; hop < (run.is_test ? 60 : MAX_HOPS); hop++) {
    const node: FlowNode | undefined = nodeId ? byId.get(nodeId) : undefined;
    if (!node) return db().from("automation_runs").update({ status: "completed", vars, current_node: null, resume_at: null, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);

    let result: StepResult;
    try {
      result = await execute(node, flow, { ...run, vars }, automation, opts.testTo ?? null);
    } catch (error) {
      await logStep(run.id, seq++, node, "error", { error: error instanceof Error ? error.message : String(error) });
      return finish("failed", error instanceof Error ? error.message : String(error));
    }

    if (result.kind === "end") {
      await logStep(run.id, seq++, node, "end");
      return db().from("automation_runs").update({ status: "completed", vars, current_node: null, resume_at: null, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
    }
    if (result.kind === "retry") {
      await logStep(run.id, seq++, node, "held", { ...result.data, until: result.until.toISOString() });
      return db().from("automation_runs").update({ status: "waiting", vars, current_node: node.id, resume_at: result.until.toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
    }

    await logStep(run.id, seq++, node, result.out, result.data);
    vars.steps[node.id] = result.out;
    const to: string | null = node.next[result.out] ?? null;

    if (result.kind === "wait") {
      if (!to) return db().from("automation_runs").update({ status: "completed", vars, current_node: null, resume_at: null, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
      return db().from("automation_runs").update({ status: "waiting", vars, current_node: to, resume_at: result.until.toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
    }
    nodeId = to;
  }
  // Hop limit: park it briefly rather than spin (a real loop always has a Wait, see validateFlow).
  return db().from("automation_runs").update({ status: "waiting", vars, current_node: nodeId, resume_at: new Date(Date.now() + 15 * 60000).toISOString(), updated_at: new Date().toISOString() }).eq("id", run.id);
}

/** Puts one person into a published automation (respecting "once per person"). */
export async function enroll(
  automation: AutomationRow,
  versionId: string,
  event: { subject: Subject; ref: string | null; data: Record<string, unknown> },
  triggerType: string,
): Promise<{ enrolled: boolean; reason?: string; runId?: string }> {
  const subject = await enrichSubject(event.subject);
  const key = subjectKey(subject);
  if (!key) return { enrolled: false, reason: "No email, phone or record id" };
  if (automation.enrollment === "once") {
    const { data: existing } = await db().from("automation_runs").select("id").eq("automation_id", automation.id).eq("subject_key", key).eq("is_test", false).limit(1);
    if (existing?.length) return { enrolled: false, reason: "Already went through this automation" };
  }
  const { data: run, error } = await db().from("automation_runs").insert({
    automation_id: automation.id, version_id: versionId, subject_key: key, subject, trigger_type: triggerType, trigger_ref: event.ref,
    vars: { subject, trigger: event.data, steps: {} }, current_node: null, status: "running",
  }).select("*").single();
  if (error) {
    if (error.code === "23505") return { enrolled: false, reason: "Already enrolled for this event" };
    throw error;
  }
  await advance(run as RunRow, automation);
  return { enrolled: true, runId: run.id };
}

/** A test run of the current draft, sent to one staff address. Waits are skipped; texts and tags are not applied. */
export async function testRun(automation: AutomationRow, draft: Flow, to: string, sample: Subject) {
  const subject = await enrichSubject({ ...sample, email: to });
  const { data: run, error } = await db().from("automation_runs").insert({
    automation_id: automation.id, version_id: null, definition: draft, subject_key: `test:${to.toLowerCase()}`, subject,
    trigger_type: triggerOf(draft)?.type ?? "trigger.manual", trigger_ref: null, vars: { subject, trigger: {}, steps: {} }, status: "running", is_test: true,
  }).select("*").single();
  if (error) throw error;
  await advance(run as RunRow, automation, { testTo: to });
  return run.id as string;
}

const RUN_BATCH = 100;

/**
 * The cron tick (every ~5 minutes): enrol people from each active automation's trigger,
 * then resume runs whose wait is over. Runs are claimed atomically, so overlaps are safe.
 */
export async function runDue(now = new Date()) {
  const report = { automations: 0, enrolled: 0, skipped: 0, resumed: 0, errors: [] as string[] };
  const { data: automations } = await db().from("automations").select("*").eq("status", "active").is("archived_at", null).not("published_version_id", "is", null);

  for (const a of (automations ?? []) as AutomationRow[]) {
    report.automations++;
    try {
      const { data: version } = await db().from("automation_versions").select("id,definition").eq("id", a.published_version_id!).maybeSingle();
      const parsed = flowSchema.safeParse(version?.definition);
      if (!parsed.success) continue;
      const trigger = triggerOf(parsed.data);
      const watcher = trigger ? WATCHERS[trigger.type] : undefined;
      if (!trigger || !watcher) continue;
      const { data: cursor } = await db().from("automation_watch_cursors").select("*").eq("automation_id", a.id).maybeSingle();
      if (!cursor || cursor.trigger_type !== trigger.type) {
        await db().from("automation_watch_cursors").upsert({ automation_id: a.id, trigger_type: trigger.type, last_seen_at: now.toISOString(), updated_at: now.toISOString() });
        continue;
      }
      const events: TriggerEvent[] = await watcher(cursor.last_seen_at, trigger.config as Record<string, unknown>, 200);
      for (const ev of events) {
        const r = await enroll(a, version!.id, ev, trigger.type);
        if (r.enrolled) report.enrolled++; else report.skipped++;
      }
      const last = events.length ? events[events.length - 1].at : null;
      if (last && last > cursor.last_seen_at) await db().from("automation_watch_cursors").update({ last_seen_at: last, updated_at: now.toISOString() }).eq("automation_id", a.id);
    } catch (error) {
      report.errors.push(`${a.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const active = new Map(((automations ?? []) as AutomationRow[]).map((a) => [a.id, a]));
  if (active.size) {
    const { data: due } = await db().from("automation_runs").select("*").in("automation_id", [...active.keys()]).eq("status", "waiting").eq("is_test", false).lte("resume_at", now.toISOString()).order("resume_at").limit(RUN_BATCH);
    for (const r of (due ?? []) as RunRow[]) {
      const { data: claimed } = await db().from("automation_runs").update({ status: "running", updated_at: now.toISOString() }).eq("id", r.id).eq("status", "waiting").select("*").maybeSingle();
      if (!claimed) continue;
      try {
        await advance(claimed as RunRow, active.get(r.automation_id)!);
        report.resumed++;
      } catch (error) {
        report.errors.push(`run ${r.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return report;
}
