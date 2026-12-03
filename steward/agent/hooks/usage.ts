import { defineHook } from "eve/hooks";
import { callApp } from "../lib/app-tools.ts";
import { principalFromAuth } from "../lib/member.ts";

/**
 * Tells the application that a reply started, finished or used a tool, for
 * Steward Analytics.
 *
 * Counts only. No message, reply, tool input or tool output is read here, and
 * the application drops anything outside its allow-list
 * (lib/steward/usage-record.ts).
 *
 * Never awaited and never throws: losing a count is fine, slowing or breaking a
 * member's conversation is not.
 */
type Ctx = { session: { id: string; auth: Parameters<typeof principalFromAuth>[0] } };

function report(ctx: Ctx, turnId: string, status: string, extra: Record<string, unknown> = {}) {
  try {
    const principalId = principalFromAuth(ctx.session.auth);
    if (!principalId) return;
    void callApp(
      "usage.record",
      { sessionId: ctx.session.id, turnId, status, at: new Date().toISOString(), ...extra },
      principalId,
    ).catch((error) => console.warn("[steward] usage not recorded", error instanceof Error ? error.message : "unknown error"));
  } catch {
    // Counting must never affect the conversation.
  }
}

/** The model is on step.started and the tokens on step.completed, so it is carried between them. */
const models = new Map<string, string>();
const MODELS_MAX = 1_000;
const stepKey = (ctx: Ctx, turnId: string, index: number) => `${ctx.session.id}/${turnId}/${index}`;

export default defineHook({
  events: {
    "turn.started": (event, ctx) => report(ctx, event.data.turnId, "started"),
    "turn.completed": (event, ctx) => report(ctx, event.data.turnId, "completed"),
    "turn.failed": (event, ctx) => report(ctx, event.data.turnId, "failed"),
    "turn.cancelled": (event, ctx) => report(ctx, event.data.turnId, "cancelled"),
    "step.started": (event, ctx) => {
      if (models.size >= MODELS_MAX) models.clear();
      models.set(stepKey(ctx, event.data.turnId, event.data.stepIndex), event.data.modelId);
    },
    "step.completed": (event, ctx) => {
      const { turnId, stepIndex, usage } = event.data;
      const key = stepKey(ctx, turnId, stepIndex);
      report(ctx, turnId, "started", {
        step: { index: stepIndex, model: models.get(key), input: usage?.inputTokens, output: usage?.outputTokens },
      });
      models.delete(key);
    },
    "action.result": (event, ctx) => {
      const result = event.data.result as { callId?: unknown; toolName?: unknown };
      report(ctx, event.data.turnId, "started", { tool: { callId: result.callId, name: result.toolName } });
    },
  },
});
