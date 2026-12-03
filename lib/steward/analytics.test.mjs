// npm run test:steward-analytics
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { buildReport, dayOf, formatDuration, membersCsv, returnRate, tokensByModel } = await import("./analytics-core.ts");
const { cleanUsageRecord } = await import("./usage-record.ts");

const now = Date.parse("2026-12-02T20:00:00Z");
const ago = (d, h = 0) => new Date(now - d * 86_400_000 - h * 3_600_000).toISOString();
const visit = (id, at, s = 600, x = {}) => ({ profile_id: id, started_at: at, last_seen_at: at, chat_seconds: s, blueprint_seconds: 0, more_seconds: 0, device: "desktop", is_staff: false, estimated: false, ...x });
const turn = (id, at, x = {}) => ({ profile_id: id, session_id: `s-${id}`, started_at: at, finished_at: new Date(Date.parse(at) + 10_000).toISOString(), status: "completed", steps: {}, tools: {}, is_staff: false, ...x });
const person = (id, paying = false) => ({ id, name: id, email: `${id}@x.co`, plan: "Free", paying });
const input = (x = {}) => ({ visits: [], turns: [], decisions: [], people: [], ...x });
const run = (i, o = {}) => buildReport(i, { days: 30, now, includeStaff: false, ...o });

test("staff are left out unless asked for", () => {
  const i = input({ visits: [visit("a", ago(1)), visit("boss", ago(1), 900, { is_staff: true })] });
  assert.equal(run(i).kpis.active.current, 1);
  assert.equal(run(i).kpis.seconds.current, 600);
  assert.equal(run(i, { includeStaff: true }).kpis.active.current, 2);
});

test("numbers compare with the period before; new means first ever", () => {
  const r = run(input({ visits: [visit("a", ago(40)), visit("a", ago(2)), visit("b", ago(1))] }));
  assert.deepEqual(r.kpis.active, { current: 2, previous: 1 });
  assert.deepEqual(r.kpis.newMembers, { current: 1, previous: 1 });
});

test("days are Arizona days", () => {
  assert.equal(dayOf("2026-12-02T06:59:00Z"), "2026-12-01");
  assert.equal(dayOf("2026-12-02T07:00:00Z"), "2026-12-02");
});

test("coming back needs a later day, inside the window, and enough time to have passed", () => {
  const i = input({
    visits: [visit("same", ago(10)), visit("same", ago(10, -1)), visit("back", ago(10)), visit("back", ago(8)), visit("late", ago(20)), visit("late", ago(2)), visit("new", ago(1))],
  });
  assert.deepEqual(returnRate(i, 7, now), { eligible: 3, returned: 1 });
  assert.deepEqual(returnRate(i, 30, now), { eligible: 0, returned: 0 });
});

test("gone quiet lists paying members only, including those who never came", () => {
  const i = input({
    visits: [visit("ok", ago(3)), visit("old", ago(20)), visit("free", ago(20))],
    people: [person("ok", true), person("old", true), person("never", true), person("free")],
  });
  assert.deepEqual(run(i).quiet.map((q) => q.id), ["old", "never"]);
});

test("features, decisions, health and tokens add up", () => {
  const t = turn("a", ago(1), { tools: { c1: "read_blueprint", c2: "read_blueprint_page", c3: "propose_wording" }, steps: { 0: { m: "m1", i: 10, o: 2 }, 1: { m: "m1", i: 5, o: 3 } } });
  const r = run(input({ turns: [t, turn("a", ago(1), { status: "failed" })], decisions: [{ profile_id: "a", operation: "approve", created_at: ago(1) }] }));
  assert.equal(r.tools.blueprint, 2);
  assert.equal(r.tools.suggestions, 1);
  assert.equal(r.decisions.approved, 1);
  assert.equal(r.health.failed, 1);
  assert.equal(r.health.avgReplySeconds, 10);
  assert.deepEqual(tokensByModel([t]), [{ model: "m1", input: 15, output: 5 }]);
});

test("durations and CSV", () => {
  assert.equal(formatDuration(0), "0m");
  assert.equal(formatDuration(20), "<1m");
  assert.equal(formatDuration(3900), "1h 5m");
  const i = input({ visits: [visit("a", ago(1))], people: [{ ...person("a"), name: '=HYPERLINK("x")' }] });
  assert.match(membersCsv(run(i).members), /"'=HYPERLINK/);
});

test("a usage report can't carry a member's words", () => {
  const secret = "my marriage is hard";
  const r = cleanUsageRecord({
    sessionId: "wrun_abc", turnId: "turn_0", status: "completed", at: secret, message: secret, text: secret,
    step: { index: 0, model: secret, input: 5, output: secret, text: secret },
    tool: { callId: "call_1", name: secret, input: { wording: secret }, output: secret },
  });
  assert.ok(r);
  assert.ok(!JSON.stringify(r).includes(secret));
  assert.deepEqual(r.steps, { 0: { i: 5 } });
  assert.deepEqual(r.tools, {});
  assert.equal(cleanUsageRecord({ sessionId: secret, turnId: "t", status: "completed" }), null);
  assert.equal(cleanUsageRecord({ sessionId: "s", turnId: "t", status: secret }), null);
});

test("reports never select titles, wording or detail", () => {
  const src = readFileSync(new URL("./analytics.ts", import.meta.url), "utf8");
  const columns = [...src.matchAll(/"([a-z_]+(?:, [a-z_]+)+)"/g)].flatMap((m) => m[1].split(", "));
  assert.ok(columns.includes("profile_id"));
  for (const c of ["title", "value", "detail", "note", "error", "wording", "clarity_note"]) assert.ok(!columns.includes(c), c);
  assert.doesNotMatch(src, /steward_(field_versions|fields|conversations|observations|selected_notes)/);
});
