import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { BLOCK_TYPES, blockCatalog, blockDef, flowSchema, layoutFlow, newNode, outputsOf, type BlockType, type Flow } from "@/lib/automations/schema";
import {
  archiveAutomation, createAutomation, enrollPerson, getAutomation, listAutomations, listRuns, publishAutomation, publishPreview,
  rollbackAutomation, runTest, saveDraft, setAutomationStatus,
} from "@/lib/automations/server";
import type { ToolDef } from "./types";

// MJG Automation Canvas through the connector (Claude / ChatGPT). The AI reads the
// block catalogue, builds or edits a DRAFT (which appears on the canvas), runs a
// test to a staff address, then asks to publish. Publishing, pausing, resuming and
// rolling back reach real people, so they need approval (preview → mjg_confirm).
// Entirely separate from the existing email automations (set_email_automation etc).

const ID = { type: "string", description: "Automation id (from automation_list)." };

const FLOW_HELP =
  "Flow JSON: {schema:1, name, settings:{timezone:'America/Phoenix', quietStart:'21:00', quietEnd:'08:00'}, start:<trigger block id>, nodes:[{id, type, label, pos:[x,y], config:{…}, next:{<output>: <block id>}}]}. " +
  "Block ids are lowercase letters/digits/underscores. Exactly one trigger block, and it is `start`. Each output links to at most one block; an unconnected output ends the run. " +
  "Email blocks use existing template ids (list_email_templates). Any loop must pass through a Wait. Positions are optional: blocks are laid out automatically.";

async function templateNames(flow: Flow) {
  const ids = flow.nodes.filter((n) => n.type === "email.send").map((n) => String((n.config as any).templateId ?? "")).filter(Boolean);
  if (!ids.length) return {};
  const { data } = await createSupabaseAdminClient().from("email_templates").select("id,name,status").in("id", ids);
  return Object.fromEntries((data ?? []).map((t) => [t.id, `${t.name} (${t.status})`]));
}

function describe(flow: Flow, templates: Record<string, string>) {
  return flow.nodes.map((n) => {
    const c = n.config as Record<string, any>;
    const extra = n.type === "email.send" ? ` → template ${templates[c.templateId] ?? c.templateId ?? "?"}`
      : n.type === "wait" ? ` ${c.amount} ${c.unit}` : n.type === "wait_until" ? ` ${c.time}${c.days?.length ? ` on ${c.days.join(",")}` : ""}`
      : n.type === "sms.send" ? `: "${c.text}"` : n.type.startsWith("tag.") || n.type === "trigger.tag_added" ? ` "${c.tag}"` : "";
    return `${n.id} [${blockDef(n.type).label}]${extra}${Object.keys(n.next).length ? ` · ${Object.entries(n.next).map(([o, t]) => `${o}→${t}`).join(", ")}` : ""}`;
  });
}

const blocks: ToolDef = {
  name: "automation_blocks",
  title: "Automation Canvas block catalogue",
  description: `Every block the MJG Automation Canvas supports (triggers, send email, send text, waits, conditions, tags, notify), with outputs and default config. Read this before building an automation. ${FLOW_HELP}`,
  domain: "ops",
  inputSchema: { type: "object", properties: {} },
  risk: "read",
  minRole: "super_admin",
  run: async () => ({
    blocks: blockCatalog(),
    condition_rule_kinds: {
      has_tag: "value = tag name", not_has_tag: "value = tag name", field_equals: "field = path like trigger.stage or subject.first_name, value",
      field_contains: "field, value", field_empty: "field", field_not_empty: "field", email_ok: "can be emailed (not unsubscribed/suppressed)",
      sms_ok: "has opted in to texts", step_output: "field = an earlier block id, value = its output (e.g. sent)",
    },
    merge_fields: "Text and notifications: {{first_name}}, {{last_name}}, {{email}}, {{trigger.<field>}} (e.g. {{trigger.stage}} for Check-In), {{first_name|friend}} for a fallback.",
    flow_format: FLOW_HELP,
  }),
};

const list: ToolDef = {
  name: "automation_list",
  title: "List automations",
  description: "Automation Canvas automations: status (draft/active/paused), trigger, live version, people currently inside, and whether the draft has unpublished changes.",
  domain: "ops",
  inputSchema: { type: "object", properties: {} },
  risk: "read",
  minRole: "super_admin",
  run: async () => ({ automations: await listAutomations() }),
};

const get: ToolDef = {
  name: "automation_get",
  title: "One automation",
  description: "An automation's draft flow (full JSON plus a readable outline), its Checks (errors block publishing), live version and version list.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string }) => {
    const x = await getAutomation(a.id);
    return {
      id: x.id, name: x.name, status: x.status, enrollment: x.enrollment, daily_cap: x.daily_cap, draft_rev: x.draft_rev,
      live_version: x.publishedVersion, versions: x.versions.map((v) => ({ version_id: v.id, version: v.version, note: v.note, at: v.created_at })),
      outline: describe(x.draft, await templateNames(x.draft)), issues: x.issues, draft: x.draft,
      dashboard_url: `/dashboard/automations/${x.id}`,
    };
  },
};

const runs: ToolDef = {
  name: "automation_runs",
  title: "Automation runs",
  description: "People who went through an automation, newest first: their status (running, waiting until…, completed, failed) and each step with its outcome (sent, skipped and why, blocked…). include_tests shows test runs too.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, include_tests: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 200 } }, required: ["id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string; include_tests?: boolean; limit?: number }) => ({ runs: await listRuns(a.id, { includeTests: a.include_tests, limit: a.limit }) }),
};

const create: ToolDef = {
  name: "automation_create",
  title: "Create an automation (draft)",
  description: `Creates a new automation as a DRAFT (nothing runs until it is published with approval). Pass a full flow as 'definition' (e.g. imported JSON, or one you built from automation_blocks), or just a name for a starter flow. Returns the id and the Checks. ${FLOW_HELP}`,
  domain: "ops",
  inputSchema: { type: "object", properties: { name: { type: "string" }, definition: { type: "object", description: "Flow JSON (optional)." } } },
  risk: "write",
  minRole: "super_admin",
  run: async (a: { name?: string; definition?: unknown }, ctx) => {
    const r = await createAutomation({ name: a.name, definition: a.definition, actorId: ctx.actorId });
    return { ...r, dashboard_url: `/dashboard/automations/${r.id}`, next: "Fix any errors in issues, then automation_test_run, then automation_publish." };
  },
};

const saveDraftTool: ToolDef = {
  name: "automation_save_draft",
  title: "Replace an automation's draft",
  description: `Replaces the whole draft flow (only the draft; the live version keeps running until published). Pass draft_rev from automation_get to avoid overwriting someone else's edit. Saves even with errors and returns the Checks. ${FLOW_HELP}`,
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, draft: { type: "object" }, draft_rev: { type: "integer" } }, required: ["id", "draft"] },
  risk: "write",
  minRole: "super_admin",
  run: async (a: { id: string; draft: any; draft_rev?: number }, ctx) => {
    const parsed = flowSchema.safeParse(a.draft);
    const current = await getAutomation(a.id);
    const draft = parsed.success && parsed.data.nodes.every((n) => n.pos[0] === 0 && n.pos[1] === 0) ? layoutFlow(parsed.data, current.draft) : a.draft;
    const r = await saveDraft(a.id, draft, a.draft_rev ?? null, ctx.actorId);
    if ("conflict" in r) return { conflict: true, message: "Someone changed this automation since you read it. Call automation_get again and reapply your change." };
    return r;
  },
};

const updateBlock: ToolDef = {
  name: "automation_update_block",
  title: "Change, add or remove one block",
  description: "Edits one block in the draft without resending the whole flow. Give block_id to change it (label, config merged in, next replaced if given), or block_id + type to add a new block (link it from another block with that block's next), or remove:true to delete it (links to it are removed). Returns the Checks.",
  domain: "ops",
  inputSchema: {
    type: "object",
    properties: {
      id: ID, block_id: { type: "string" }, type: { type: "string", description: "Block type, only when adding (see automation_blocks)." },
      label: { type: "string" }, config: { type: "object" }, next: { type: "object", description: "{output: blockId} — replaces the block's links." },
      remove: { type: "boolean" },
    },
    required: ["id", "block_id"],
  },
  risk: "write",
  minRole: "super_admin",
  run: async (a: { id: string; block_id: string; type?: string; label?: string; config?: Record<string, unknown>; next?: Record<string, string>; remove?: boolean }, ctx) => {
    const current = await getAutomation(a.id);
    let flow = current.draft;
    const exists = flow.nodes.some((n) => n.id === a.block_id);
    if (a.remove) {
      if (a.block_id === flow.start) throw new Error("The trigger can't be removed; change its type instead.");
      flow = { ...flow, nodes: flow.nodes.filter((n) => n.id !== a.block_id).map((n) => ({ ...n, next: Object.fromEntries(Object.entries(n.next).filter(([, to]) => to !== a.block_id)) })) };
    } else if (!exists) {
      if (!a.type || !BLOCK_TYPES.includes(a.type as BlockType)) throw new Error("To add a block, give a valid type (see automation_blocks).");
      if (!/^[a-z][a-z0-9_]{0,39}$/.test(a.block_id)) throw new Error("Block ids are lowercase letters, digits and underscores.");
      const node = { ...newNode(a.type as BlockType, flow.nodes.map((n) => n.id), [0, 0]), id: a.block_id, label: a.label ?? "", config: { ...newNode(a.type as BlockType, [], [0, 0]).config, ...(a.config ?? {}) }, next: a.next ?? {} };
      flow = layoutFlow({ ...flow, nodes: [...flow.nodes, node] }, flow);
    } else {
      flow = {
        ...flow,
        nodes: flow.nodes.map((n) => {
          if (n.id !== a.block_id) return n;
          if (a.type && !BLOCK_TYPES.includes(a.type as BlockType)) throw new Error("Unknown block type (see automation_blocks).");
          const type = (a.type as BlockType) ?? n.type;
          const config = a.config ? { ...(a.type && a.type !== n.type ? {} : n.config), ...a.config } : n.config;
          const outs = outputsOf({ type, config });
          const next = a.next ?? Object.fromEntries(Object.entries(n.next).filter(([o]) => outs.includes(o)));
          return { ...n, type, label: a.label ?? n.label, config, next };
        }),
      };
    }
    const r = await saveDraft(a.id, flow, current.draft_rev, ctx.actorId);
    if ("conflict" in r) return { conflict: true, message: "Someone changed this automation at the same moment. Try again." };
    return { ...r, outline: describe(flow, await templateNames(flow)) };
  },
};

const testRunTool: ToolDef = {
  name: "automation_test_run",
  title: "Test an automation",
  description: "Plays the current DRAFT once for a Super Admin/Admin email address: emails go to that address with a [Test] subject, waits are skipped, texts and tags are NOT applied (shown in the result instead). Returns each step and its outcome.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, to: { type: "string", description: "A staff email address (default: you)." }, first_name: { type: "string" } }, required: ["id"] },
  risk: "write",
  minRole: "super_admin",
  run: async (a: { id: string; to?: string; first_name?: string }, ctx) => runTest(a.id, a.to || ctx.actorEmail, ctx.actorId, a.first_name),
};

const enrollTool: ToolDef = {
  name: "automation_enroll",
  title: "Add one person to an automation",
  description: "Puts one person (by email) into a LIVE automation now, whatever its trigger. They start at the first step (respecting 'once per person'). Reaches a real person.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, email: { type: "string" }, first_name: { type: "string" }, phone: { type: "string" } }, required: ["id", "email"] },
  risk: "write",
  minRole: "super_admin",
  summarize: (a: { id: string; email: string }) => `Add ${a.email} to automation ${a.id}`,
  run: async (a: { id: string; email: string; first_name?: string; phone?: string }, ctx) => enrollPerson(a.id, a, ctx.actorId),
};

const publish: ToolDef = {
  name: "automation_publish",
  title: "Publish an automation",
  description: "Makes the current draft the live version and turns the automation on (if it was a draft). Refuses while Checks show errors. By default only people who trigger it from now on enter; backfill_days (0–90) also enrols people who triggered it in the last N days. People already inside keep the version they started on. Needs approval.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, note: { type: "string" }, backfill_days: { type: "integer", minimum: 0, maximum: 90 } }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string; backfill_days?: number }) => `Publish automation ${a.id}${a.backfill_days ? ` (including the last ${a.backfill_days} days)` : ""}`,
  preview: async (a: { id: string; backfill_days?: number }) => {
    const p = await publishPreview(a.id, a.backfill_days ?? 0);
    const x = await getAutomation(a.id);
    return { ...p, outline: describe(x.draft, await templateNames(x.draft)) };
  },
  run: async (a: { id: string; note?: string; backfill_days?: number }, ctx) => publishAutomation(a.id, { note: a.note, backfillDays: a.backfill_days ?? 0, actorId: ctx.actorId }),
};

const pause: ToolDef = {
  name: "automation_pause",
  title: "Pause an automation",
  description: "Stops an automation: nobody new enters and people inside wait where they are until it is resumed. Needs approval.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string }) => `Pause automation ${a.id}`,
  run: async (a: { id: string }, ctx) => setAutomationStatus(a.id, "paused", ctx.actorId),
};

const resume: ToolDef = {
  name: "automation_resume",
  title: "Resume an automation",
  description: "Turns a paused automation back on: people waiting continue (any wait that ended while paused runs right away) and new people enter from its trigger. Needs approval.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string }) => `Resume automation ${a.id}`,
  run: async (a: { id: string }, ctx) => setAutomationStatus(a.id, "active", ctx.actorId),
};

const rollback: ToolDef = {
  name: "automation_rollback",
  title: "Roll back an automation",
  description: "Makes an earlier published version live again (and copies it into the draft). New people follow it; people already inside keep their version. Needs approval.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID, version_id: { type: "string" } }, required: ["id", "version_id"] },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string; version_id: string }) => `Roll automation ${a.id} back to version ${a.version_id}`,
  run: async (a: { id: string; version_id: string }, ctx) => rollbackAutomation(a.id, a.version_id, ctx.actorId),
};

const archive: ToolDef = {
  name: "automation_archive",
  title: "Archive an automation",
  description: "Turns an automation off for good and takes everyone out of it. Needs approval.",
  domain: "ops",
  inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: { id: string }) => `Archive automation ${a.id} and stop all its runs`,
  run: async (a: { id: string }, ctx) => { await archiveAutomation(a.id, ctx.actorId); return { ok: true }; },
};

export const AUTOMATION_TOOLS: ToolDef[] = [blocks, list, get, runs, create, saveDraftTool, updateBlock, testRunTool, enrollTool, publish, pause, resume, rollback, archive];
