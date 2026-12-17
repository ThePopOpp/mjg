import { z } from "zod";

// MJG Automation Canvas flow format. One JSON document per draft or published
// version; the canvas, the validator, the runner, JSON import/export and the MCP
// tools (Claude / ChatGPT) all read flows through this file. Ported from Redial's
// Call Tree (Echo src/lib/flows/schema.ts), with one registry object per block.
// No "@/" imports, so `node --test` can load it directly.

export const FLOW_SCHEMA = 1;
export const MAX_NODES = 120;

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Block ids are lowercase letters, digits and underscores.");
const text = (max: number) => z.string().trim().max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time like 09:00.");
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export const RULE_KINDS = [
  "has_tag", "not_has_tag", "field_equals", "field_contains", "field_empty", "field_not_empty", "email_ok", "sms_ok", "step_output",
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

const rule = z.object({
  out: z.string().regex(/^rule_[a-z0-9_]{1,20}$/, "Rule outputs are named rule_1, rule_2…"),
  kind: z.enum(RULE_KINDS),
  field: text(80).optional(),
  value: text(200).optional(),
});
export type ConditionRule = z.infer<typeof rule>;

export type BlockCategory = "Triggers" | "Messages" | "Timing" | "Logic" | "People";

type BlockDef = {
  label: string;
  category: BlockCategory;
  description: string;
  /** lucide icon name (see components/automations/block-icon.tsx). */
  icon: string;
  outs: readonly string[];
  config: z.ZodTypeAny;
  defaults: Record<string, unknown>;
  /** Starts a flow. */
  trigger?: boolean;
  /** Pauses the run (so a loop through it is allowed). */
  waits?: boolean;
};

const none = z.object({}).passthrough();

export const BLOCKS = {
  // ── Triggers: who enters the automation ────────────────────────────────────
  "trigger.check_in_completed": { label: "Check-In completed", category: "Triggers", icon: "clipboard-check", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "Someone finishes the Created for More Check-In" },
  "trigger.energy_audit_completed": { label: "Energy Audit completed", category: "Triggers", icon: "battery-charging", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "Someone finishes the Energy Audit" },
  "trigger.account_created": { label: "New account", category: "Triggers", icon: "user-plus", trigger: true, outs: ["next"],
    config: z.object({ role: z.enum(["any", "participant", "facilitator"]).default("any") }), defaults: { role: "any" },
    description: "A participant or facilitator registers" },
  "trigger.journey_joined": { label: "Joined the 7-day journey", category: "Triggers", icon: "route", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "A new participant record is created" },
  "trigger.form_submitted": { label: "Form submitted", category: "Triggers", icon: "file-input", trigger: true, outs: ["next"],
    config: z.object({ formType: text(60).default("") }), defaults: { formType: "" },
    description: "A website form is sent (optionally one form type)" },
  "trigger.book_waitlist_joined": { label: "Book waitlist joined", category: "Triggers", icon: "book-open", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "Someone joins the book waitlist" },
  "trigger.newsletter_confirmed": { label: "Newsletter confirmed", category: "Triggers", icon: "mail-check", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "A contact confirms their newsletter subscription" },
  "trigger.facilitator_application": { label: "Facilitator application", category: "Triggers", icon: "hand-heart", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "Someone applies to facilitate with a church" },
  "trigger.purchase_completed": { label: "Purchase completed", category: "Triggers", icon: "shopping-bag", trigger: true, outs: ["next"],
    config: z.object({ offerKey: text(80).default("") }), defaults: { offerKey: "" },
    description: "A paid order (optionally one offer)" },
  "trigger.tag_added": { label: "Tag added", category: "Triggers", icon: "tag", trigger: true, outs: ["next"],
    config: z.object({ tag: text(80).min(1, "Choose a tag.") }), defaults: { tag: "" },
    description: "A participant gets a tag" },
  "trigger.manual": { label: "Added by hand", category: "Triggers", icon: "hand", trigger: true, outs: ["next"], config: none, defaults: {},
    description: "People you (or Claude / ChatGPT) add" },

  // ── Messages ───────────────────────────────────────────────────────────────
  "email.send": { label: "Send email", category: "Messages", icon: "mail", outs: ["sent", "skipped", "failed"],
    config: z.object({ templateId: z.string().uuid("Choose an email template.") }), defaults: { templateId: "" },
    description: "Send one of your email templates" },
  "sms.send": { label: "Send text", category: "Messages", icon: "message-square", outs: ["sent", "blocked", "failed"],
    config: z.object({ text: text(640).min(1, "Write the text message.") }), defaults: { text: "Hi {{first_name}}, " },
    description: "Text people who have opted in" },
  "notify.staff": { label: "Notify the team", category: "Messages", icon: "bell", outs: ["next"],
    config: z.object({ message: text(500).min(1, "Write the notification."), email: z.string().email().or(z.literal("")).default("") }),
    defaults: { message: "{{first_name}} reached this step.", email: "" },
    description: "Dashboard notification, optionally an email" },

  // ── Timing ─────────────────────────────────────────────────────────────────
  wait: { label: "Wait", category: "Timing", icon: "hourglass", waits: true, outs: ["next"],
    config: z.object({ amount: z.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }), defaults: { amount: 1, unit: "days" },
    description: "Pause for minutes, hours or days" },
  wait_until: { label: "Wait until", category: "Timing", icon: "alarm-clock", waits: true, outs: ["next"],
    config: z.object({ time, days: z.array(z.enum(DAYS)).max(7).default([]) }), defaults: { time: "09:00", days: [] },
    description: "Pause until a time of day (and day of week)" },

  // ── Logic ──────────────────────────────────────────────────────────────────
  condition: { label: "Condition", category: "Logic", icon: "split", outs: ["else"],
    config: z.object({ rules: z.array(rule).min(1, "Add at least one rule.").max(8) }),
    defaults: { rules: [{ out: "rule_1", kind: "has_tag", value: "" }] },
    description: "Send people down different paths" },
  end: { label: "End", category: "Logic", icon: "flag", outs: [], config: none, defaults: {},
    description: "The automation is finished for this person" },

  // ── People ─────────────────────────────────────────────────────────────────
  "tag.add": { label: "Add tag", category: "People", icon: "tag", outs: ["next"],
    config: z.object({ tag: text(80).min(1, "Choose a tag.") }), defaults: { tag: "" },
    description: "Tag the person (participant or contact)" },
  "tag.remove": { label: "Remove tag", category: "People", icon: "tag", outs: ["next"],
    config: z.object({ tag: text(80).min(1, "Choose a tag.") }), defaults: { tag: "" },
    description: "Take a tag off the person" },
} as const satisfies Record<string, BlockDef>;

export type BlockType = keyof typeof BLOCKS;
export const BLOCK_TYPES = Object.keys(BLOCKS) as BlockType[];
export const TRIGGER_TYPES = BLOCK_TYPES.filter((t) => (BLOCKS[t] as BlockDef).trigger);
export const CATEGORIES: BlockCategory[] = ["Triggers", "Messages", "Timing", "Logic", "People"];
export const blockDef = (t: BlockType): BlockDef => BLOCKS[t] as BlockDef;

const node = z.object({
  id,
  type: z.enum(BLOCK_TYPES as [BlockType, ...BlockType[]]),
  label: text(80).default(""),
  pos: z.tuple([z.number().finite(), z.number().finite()]).default([0, 0]),
  config: z.record(z.string(), z.unknown()).default({}),
  next: z.record(z.string(), id).default({}),
});

export const flowSchema = z.object({
  schema: z.literal(FLOW_SCHEMA).default(FLOW_SCHEMA),
  name: text(80).min(1),
  settings: z.object({
    timezone: text(60).default("America/Phoenix"),
    /** Texts are held until these quiet hours end (local time). */
    quietStart: time.default("21:00"),
    quietEnd: time.default("08:00"),
  }).default({ timezone: "America/Phoenix", quietStart: "21:00", quietEnd: "08:00" }),
  start: id,
  nodes: z.array(node).min(1).max(MAX_NODES),
});

export type Flow = z.infer<typeof flowSchema>;
export type FlowNode = Flow["nodes"][number];

/** A node's outputs: the block's fixed ones plus one per condition rule. */
export function outputsOf(n: Pick<FlowNode, "type" | "config">): string[] {
  const fixed: readonly string[] = blockDef(n.type).outs;
  const rules = n.type === "condition" ? ((n.config as { rules?: { out: string }[] }).rules ?? []) : [];
  return [...rules.map((r) => r.out), ...fixed];
}

export const OUT_LABELS: Record<string, string> = {
  next: "Next", sent: "Sent", skipped: "Skipped", failed: "Failed", blocked: "Not allowed", else: "Otherwise",
};

export type Issue = { level: "error" | "warning"; node?: string; message: string };

// Outputs that are fine to leave unconnected (the run just ends there).
const OPTIONAL_OUTS = new Set(["skipped", "failed", "blocked", "else"]);

const nameOf = (n: FlowNode) => n.label || blockDef(n.type).label;

/** Checks a flow. Errors block publishing; warnings don't. Drafts save either way. */
export function validateFlow(input: unknown): { flow: Flow | null; issues: Issue[] } {
  const parsed = flowSchema.safeParse(input);
  if (!parsed.success) {
    return { flow: null, issues: parsed.error.issues.slice(0, 20).map((i) => ({ level: "error" as const, message: `${i.path.join(".") || "flow"}: ${i.message}` })) };
  }
  const flow = parsed.data;
  const issues: Issue[] = [];
  const byId = new Map<string, FlowNode>();
  for (const n of flow.nodes) {
    if (byId.has(n.id)) issues.push({ level: "error", node: n.id, message: `Two blocks share the id "${n.id}".` });
    byId.set(n.id, n);
  }

  const start = byId.get(flow.start);
  if (!start) issues.push({ level: "error", message: "The automation has no starting block." });
  else if (!blockDef(start.type).trigger) issues.push({ level: "error", node: start.id, message: "The automation must start with a trigger block." });
  if (flow.nodes.filter((n) => blockDef(n.type).trigger).length > 1) issues.push({ level: "error", message: "An automation can have only one trigger." });

  for (const n of flow.nodes) {
    const cfg = blockDef(n.type).config.safeParse(n.config);
    if (!cfg.success) {
      for (const i of cfg.error.issues.slice(0, 3)) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: ${i.message}` });
      continue;
    }
    const outs = outputsOf({ ...n, config: cfg.data as Record<string, unknown> });
    if (new Set(outs).size !== outs.length) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: two outputs have the same name.` });
    if (n.type === "condition") {
      for (const r of (cfg.data as { rules: ConditionRule[] }).rules) {
        const needsValue = ["has_tag", "not_has_tag", "field_equals", "field_contains", "step_output"].includes(r.kind);
        const needsField = r.kind.startsWith("field_") || r.kind === "step_output";
        if (needsField && !r.field) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: a rule needs a field.` });
        if (needsValue && !r.value) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: a rule needs a value.` });
      }
    }
    for (const [out, to] of Object.entries(n.next)) {
      if (!outs.includes(out)) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: "${out}" isn't one of its outputs.` });
      else if (!byId.has(to)) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: "${out}" goes to a block that doesn't exist.` });
      else if (to === flow.start) issues.push({ level: "error", node: n.id, message: `${nameOf(n)}: can't go back to the trigger.` });
    }
    for (const out of outs) {
      if (!n.next[out] && !OPTIONAL_OUTS.has(out)) issues.push({ level: "warning", node: n.id, message: `${nameOf(n)}: "${OUT_LABELS[out] ?? out}" isn't connected (the automation ends there).` });
    }
  }

  if (start) {
    const seen = new Set<string>([start.id]);
    const queue = [start.id];
    while (queue.length) {
      const cur = byId.get(queue.shift()!);
      for (const to of Object.values(cur?.next ?? {})) if (byId.has(to) && !seen.has(to)) { seen.add(to); queue.push(to); }
    }
    for (const n of flow.nodes) if (!seen.has(n.id)) issues.push({ level: "warning", node: n.id, message: `${nameOf(n)} can't be reached.` });
    if (!flow.nodes.some((n) => n.type === "email.send" || n.type === "sms.send" || n.type === "notify.staff" || n.type.startsWith("tag."))) {
      issues.push({ level: "warning", message: "Nothing happens yet: add a Send email, Send text, Notify or Tag block." });
    }
  }

  // A loop must contain a Wait, or it would spin (and message people) endlessly.
  const instant = (n: FlowNode) => !blockDef(n.type).waits;
  const state = new Map<string, 1 | 2>();
  const visit = (nid: string, path: string[]): string[] | null => {
    state.set(nid, 1);
    for (const to of Object.values(byId.get(nid)!.next)) {
      const t = byId.get(to);
      if (!t || !instant(t)) continue;
      if (state.get(to) === 1) return [...path, to];
      if (!state.has(to)) { const found = visit(to, [...path, to]); if (found) return found; }
    }
    state.set(nid, 2);
    return null;
  };
  for (const n of flow.nodes) {
    if (!instant(n) || state.has(n.id)) continue;
    const loop = visit(n.id, [n.id]);
    if (loop) { issues.push({ level: "error", node: n.id, message: `These blocks loop without a Wait: ${loop.map((x) => nameOf(byId.get(x)!)).join(" → ")}.` }); break; }
  }

  return { flow, issues };
}

export const canPublish = (issues: Issue[]) => !issues.some((i) => i.level === "error");

/** JSON with object keys sorted, so a flow read back from Postgres jsonb (which reorders keys) compares equal. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).filter((k) => (v as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** True when two flows are the same apart from key order. */
export const sameFlow = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

export function triggerOf(flow: Pick<Flow, "start" | "nodes">): FlowNode | null {
  const n = flow.nodes.find((x) => x.id === flow.start);
  return n && blockDef(n.type).trigger ? n : null;
}

// ── Building helpers (canvas, AI, import) ───────────────────────────────────

export function newNodeId(type: BlockType, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = type.replace(/^trigger\./, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "block";
  const stem = /^[a-z]/.test(base) ? base : `b_${base}`;
  for (let i = 1; i < 1000; i++) {
    const candidate = `${stem}_${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${stem}_${Date.now() % 100000}`;
}

export function newNode(type: BlockType, taken: Iterable<string>, pos: [number, number]): FlowNode {
  return { id: newNodeId(type, taken), type, label: "", pos, config: structuredClone(blockDef(type).defaults), next: {} };
}

export function starterFlow(name = "New automation"): Flow {
  return layoutFlow({
    schema: FLOW_SCHEMA,
    name,
    settings: { timezone: "America/Phoenix", quietStart: "21:00", quietEnd: "08:00" },
    start: "trigger",
    nodes: [
      { id: "trigger", type: "trigger.manual", label: "", pos: [0, 0], config: {}, next: { next: "wait_1" } },
      { id: "wait_1", type: "wait", label: "", pos: [0, 0], config: { amount: 1, unit: "days" }, next: { next: "email_1" } },
      { id: "email_1", type: "email.send", label: "", pos: [0, 0], config: { templateId: "" }, next: {} },
    ],
  });
}

/**
 * Lays blocks out in rows by depth from the trigger (Tidy up, imports, AI). When most
 * of the flow is new everything is placed fresh; otherwise existing blocks stay put.
 */
export function layoutFlow(next: Flow, current: Flow | null = null): Flow {
  const old = new Map((current?.nodes ?? []).map((n) => [n.id, n.pos]));
  const kept = next.nodes.filter((n) => old.has(n.id)).length;
  const fresh = kept * 2 < next.nodes.length;
  const depth = new Map<string, number>([[next.start, 0]]);
  const queue = [next.start];
  while (queue.length) {
    const nid = queue.shift()!;
    const n = next.nodes.find((x) => x.id === nid);
    for (const to of Object.values(n?.next ?? {})) if (!depth.has(to)) { depth.set(to, depth.get(nid)! + 1); queue.push(to); }
  }
  const top = fresh ? 0 : Math.max(0, ...next.nodes.filter((n) => old.has(n.id)).map((n) => old.get(n.id)![1])) + 220;
  const perRow = new Map<number, number>();
  const rowSize = new Map<number, number>();
  for (const n of next.nodes) if (fresh || !old.has(n.id)) { const d = depth.get(n.id) ?? 99; rowSize.set(d, (rowSize.get(d) ?? 0) + 1); }
  const rows = [...rowSize.keys()].sort((a, b) => a - b);
  return {
    ...next,
    nodes: next.nodes.map((n) => {
      if (!fresh && old.has(n.id)) return { ...n, pos: old.get(n.id)! };
      const d = depth.get(n.id) ?? 99;
      const i = perRow.get(d) ?? 0;
      perRow.set(d, i + 1);
      const width = rowSize.get(d) ?? 1;
      return { ...n, pos: [Math.round((i - (width - 1) / 2) * 320), top + rows.indexOf(d) * 190] as [number, number] };
    }),
  };
}

/** A plain-language description of every block, for Claude / ChatGPT (automation_blocks). */
export function blockCatalog() {
  return BLOCK_TYPES.map((type) => {
    const d = blockDef(type);
    return {
      type,
      label: d.label,
      category: d.category,
      description: d.description,
      outputs: type === "condition" ? ["rule_1 … rule_8 (one per rule)", "else"] : d.outs,
      defaultConfig: d.defaults,
    };
  });
}
