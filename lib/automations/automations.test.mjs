import test from "node:test";
import assert from "node:assert/strict";
import { validateFlow, outputsOf, starterFlow, layoutFlow, newNodeId, canPublish, blockCatalog, TRIGGER_TYPES, sameFlow } from "./schema.ts";
import { render, conditionOutput, nextLocalTime, quietUntil, localParts, addDelay } from "./eval.ts";

const T = "11111111-1111-4111-8111-111111111111";
const flow = (nodes, start = "t") => ({ schema: 1, name: "Test", start, nodes });

test("a complete flow publishes with no errors", () => {
  const f = flow([
    { id: "t", type: "trigger.check_in_completed", next: { next: "w" } },
    { id: "w", type: "wait", config: { amount: 1, unit: "days" }, next: { next: "e" } },
    { id: "e", type: "email.send", config: { templateId: T }, next: { sent: "end" } },
    { id: "end", type: "end" },
  ]);
  const { issues } = validateFlow(f);
  assert.equal(canPublish(issues), true, JSON.stringify(issues));
});

test("validator catches the mistakes people (and AIs) make", () => {
  const msgs = (f) => validateFlow(f).issues.filter((i) => i.level === "error").map((i) => i.message).join(" | ");
  assert.match(msgs(flow([{ id: "e", type: "email.send", config: { templateId: T } }], "e")), /must start with a trigger/);
  assert.match(msgs(flow([{ id: "t", type: "trigger.manual", next: { next: "x" } }])), /doesn't exist/);
  assert.match(msgs(flow([{ id: "t", type: "trigger.manual", next: { next: "e" } }, { id: "e", type: "email.send", config: { templateId: "nope" } }])), /email template/);
  assert.match(msgs(flow([{ id: "t", type: "trigger.manual", next: { next: "a" } }, { id: "a", type: "tag.add", config: { tag: "x" }, next: { next: "b" } }, { id: "b", type: "tag.remove", config: { tag: "x" }, next: { next: "a" } }])), /loop without a Wait/);
  assert.match(msgs(flow([{ id: "t", type: "trigger.manual", next: { next: "u" } }, { id: "u", type: "trigger.manual" }])), /only one trigger/);
  // A loop through a Wait is fine (e.g. a weekly reminder).
  const ok = flow([{ id: "t", type: "trigger.manual", next: { next: "w" } }, { id: "w", type: "wait", config: { amount: 7, unit: "days" }, next: { next: "a" } }, { id: "a", type: "tag.add", config: { tag: "x" }, next: { next: "w" } }]);
  assert.equal(canPublish(validateFlow(ok).issues), true);
});

test("condition outputs come from its rules, plus else", () => {
  assert.deepEqual(outputsOf({ type: "condition", config: { rules: [{ out: "rule_1" }, { out: "rule_2" }] } }), ["rule_1", "rule_2", "else"]);
  assert.deepEqual(outputsOf({ type: "email.send", config: {} }), ["sent", "skipped", "failed"]);
});

test("starter flow, layout and ids", () => {
  const s = starterFlow("Welcome");
  assert.equal(s.name, "Welcome");
  assert.ok(s.nodes.every((n) => Array.isArray(n.pos)));
  assert.ok(layoutFlow(s).nodes[0].pos[1] < layoutFlow(s).nodes[2].pos[1]);
  assert.equal(newNodeId("email.send", ["email_send_1"]), "email_send_2");
  assert.equal(newNodeId("trigger.tag_added", []), "tag_added_1");
  assert.ok(TRIGGER_TYPES.includes("trigger.manual"));
  assert.ok(blockCatalog().some((b) => b.type === "condition"));
});

test("render fills merge fields with sensible fallbacks", () => {
  const vars = { subject: { first_name: "Mike" }, trigger: { stage: "Building" }, steps: {} };
  assert.equal(render("Hi {{first_name}}, stage {{trigger.stage}}", vars), "Hi Mike, stage Building");
  assert.equal(render("Hi {{first_name}}", { subject: {}, trigger: {}, steps: {} }), "Hi there");
  assert.equal(render("Hi {{ first_name | friend }}", { subject: {}, trigger: {}, steps: {} }), "Hi friend");
});

test("conditions pick the first matching rule", () => {
  const vars = { subject: { email: "a@b.co" }, trigger: { stage: "Drifting" }, steps: { e: "sent" }, tags: ["Facilitator"] };
  const rules = [
    { out: "rule_1", kind: "has_tag", value: "pastor" },
    { out: "rule_2", kind: "field_equals", field: "trigger.stage", value: "drifting" },
  ];
  assert.equal(conditionOutput(rules, vars), "rule_2");
  assert.equal(conditionOutput([{ out: "rule_1", kind: "has_tag", value: "facilitator" }], vars), "rule_1");
  assert.equal(conditionOutput([{ out: "rule_1", kind: "step_output", field: "e", value: "skipped" }], vars), "else");
});

test("wait-until and quiet hours use the automation's time zone (Phoenix = UTC-7)", () => {
  const tz = "America/Phoenix";
  const now = new Date("2026-12-16T22:30:00Z"); // 3:30pm Wed in Phoenix
  const nine = nextLocalTime(now, tz, "09:00");
  assert.equal(nine.toISOString(), "2026-12-17T16:00:00.000Z"); // 9am Thu Phoenix
  const monday = nextLocalTime(now, tz, "09:00", ["mon"]);
  assert.equal(localParts(monday, tz).weekday, "mon");
  assert.equal(quietUntil(now, tz, "21:00", "08:00"), null);
  const late = new Date("2026-12-17T05:00:00Z"); // 10pm Phoenix
  assert.equal(quietUntil(late, tz, "21:00", "08:00").toISOString(), "2026-12-17T15:00:00.000Z"); // 8am Phoenix
  assert.equal(addDelay(now, 2, "hours").toISOString(), "2026-12-17T00:30:00.000Z");
});

test("sameFlow ignores key order (Postgres jsonb reorders keys)", () => {
  const a = starterFlow("X");
  const reordered = JSON.parse(JSON.stringify(a), (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  assert.equal(sameFlow(a, reordered), true);
  assert.equal(sameFlow(a, { ...a, name: "Y" }), false);
});
