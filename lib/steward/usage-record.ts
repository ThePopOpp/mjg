// What a Steward usage report may contain. Pure, so it is tested directly.
//
// Built field by field from an allow-list: numbers, a model id, a status and the
// names of our own tools. There is nowhere in the result for a member's words to
// go, whatever the caller sends.

const ID = /^[A-Za-z0-9_:-]{1,128}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const STATUSES = ["started", "completed", "failed", "cancelled"] as const;
export const TRACKED_TOOLS = ["read_blueprint", "read_blueprint_page", "read_assessments", "search_library", "propose_wording"] as const;

export type UsageRecord = {
  sessionId: string;
  turnId: string;
  at: string;
  status: (typeof STATUSES)[number];
  steps: Record<string, { m?: string; i?: number; o?: number }>;
  tools: Record<string, string>;
};

const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 10_000_000 ? Math.round(v) : undefined);

export function cleanUsageRecord(raw: unknown, now = Date.now()): UsageRecord | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const sessionId = typeof r.sessionId === "string" && ID.test(r.sessionId) ? r.sessionId : null;
  const turnId = typeof r.turnId === "string" && ID.test(r.turnId) ? r.turnId : null;
  const status = STATUSES.find((s) => s === r.status);
  if (!sessionId || !turnId || !status) return null;

  // A clock that is far off would put the reply on the wrong day; use ours instead.
  const sent = typeof r.at === "string" ? Date.parse(r.at) : NaN;
  const at = new Date(Math.abs(sent - now) < 10 * 60_000 ? sent : now).toISOString();

  const steps: UsageRecord["steps"] = {};
  const step = (r.step ?? null) as Record<string, unknown> | null;
  if (step && Number.isInteger(step.index) && (step.index as number) >= 0 && (step.index as number) < 1000) {
    const m = typeof step.model === "string" && MODEL.test(step.model) ? step.model : undefined;
    const i = tokens(step.input);
    const o = tokens(step.output);
    steps[String(step.index)] = { ...(m ? { m } : {}), ...(i !== undefined ? { i } : {}), ...(o !== undefined ? { o } : {}) };
  }

  const tools: UsageRecord["tools"] = {};
  const tool = (r.tool ?? null) as Record<string, unknown> | null;
  const name = TRACKED_TOOLS.find((t) => t === tool?.name);
  if (tool && name && typeof tool.callId === "string" && ID.test(tool.callId)) tools[tool.callId] = name;

  return { sessionId, turnId, at, status, steps, tools };
}
