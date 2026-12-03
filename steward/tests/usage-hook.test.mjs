// npm run test:usage — the Steward Analytics hook sends counts, never words, and never throws.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.MJG_APP_URL = "http://app.test";
process.env.STEWARD_AGENT_SECRET = "s";
const { default: hook } = await import("../agent/hooks/usage.ts");

const secret = "my marriage is hard";
const ctx = { session: { id: "wrun_1", auth: { current: { principalId: "user-1" } } } };
const settle = () => new Promise((r) => setTimeout(r, 20));

test("reports times, tokens and tool names without any text", async () => {
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ ok: true, result: { recorded: true } });
  };
  hook.events["turn.started"]({ data: { turnId: "t1" } }, ctx);
  hook.events["step.started"]({ data: { turnId: "t1", stepIndex: 0, modelId: "gpt-x" } }, ctx);
  hook.events["action.result"]({ data: { turnId: "t1", result: { callId: "c1", toolName: "propose_wording", output: secret } } }, ctx);
  hook.events["step.completed"]({ data: { turnId: "t1", stepIndex: 0, usage: { inputTokens: 9, outputTokens: 4 } } }, ctx);
  hook.events["turn.failed"]({ data: { turnId: "t1", message: secret, code: "x" } }, ctx);
  await settle();
  assert.equal(sent.length, 4);
  assert.ok(sent.every((s) => s.tool === "usage.record" && s.principalId === "user-1" && s.args.sessionId === "wrun_1"));
  assert.deepEqual(sent[1].args.tool, { callId: "c1", name: "propose_wording" });
  assert.deepEqual(sent[2].args.step, { index: 0, model: "gpt-x", input: 9, output: 4 });
  assert.equal(sent[3].args.status, "failed");
  assert.ok(!JSON.stringify(sent).includes(secret));
});

test("a dead or missing app never breaks a reply", async () => {
  globalThis.fetch = async () => { throw new Error("down"); };
  assert.equal(hook.events["turn.started"]({ data: { turnId: "t2" } }, ctx), undefined);
  delete process.env.MJG_APP_URL;
  hook.events["turn.completed"]({ data: { turnId: "t2" } }, ctx);
  hook.events["turn.completed"]({ data: { turnId: "t2" } }, { session: { id: "x", auth: null } });
  await settle();
});
