#!/usr/bin/env node
/**
 * One-time: rebuilds past Steward usage (steward_turns, and estimated
 * steward_visits) from Steward's saved event log.
 *
 * Reads event types, times, models, token counts and tool names. Message text is
 * in the same log but is never kept, printed or written anywhere.
 *
 *   node scripts/steward-usage-backfill.mjs           dry run
 *   node scripts/steward-usage-backfill.mjs --write   save (safe to run again)
 */
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: ".env.local", quiet: true });
const WRITE = process.argv.includes("--write");
const TOOLS = new Set(["read_blueprint", "read_blueprint_page", "read_assessments", "search_library", "propose_wording"]);
const GAP_MS = 5 * 60_000;
const VISIT_MS = 30 * 60_000;

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

/** A chunk is length-prefixed `devl[["Uint8Array",1],"<base64>"]` frames. */
function decode(buffers) {
  const out = [];
  const text = Buffer.concat(buffers).toString("latin1");
  for (const m of text.matchAll(/devl\[\["Uint8Array",1\],(?:\["ArrayBuffer",)?"([A-Za-z0-9+/=]*)"/g)) out.push(Buffer.from(m[1], "base64"));
  return Buffer.concat(out).toString("utf8");
}

const owners = (await db.query(
  `select o.session_id, o.profile_id, o.created_at, p.role in ('super_admin','admin') staff
   from steward_session_owners o join profiles p on p.id = o.profile_id order by o.created_at`,
)).rows;

const turns = [];
const points = new Map(); // profile -> activity times
const staffOf = new Map();
let unreadable = 0;

for (const o of owners) {
  staffOf.set(o.profile_id, o.staff);
  const { rows } = await db.query("select data from workflow.workflow_stream_chunks where run_id = $1 and not eof order by id", [o.session_id]);
  const byId = new Map();
  let events = 0;
  for (const line of decode(rows.map((r) => r.data)).split("\n")) {
    if (!line.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const at = e.meta?.at;
    const id = e.data?.turnId;
    if (!at || !id) continue;
    events++;
    const t = byId.get(id) ?? { s: o, id, start: at, end: null, status: "started", steps: {}, tools: {} };
    byId.set(id, t);
    if (at < t.start) t.start = at;
    const step = () => (t.steps[String(e.data.stepIndex)] ??= {});
    if (e.type === "step.started" && typeof e.data.modelId === "string") step().m = e.data.modelId;
    if (e.type === "step.completed") {
      if (Number.isFinite(e.data.usage?.inputTokens)) step().i = e.data.usage.inputTokens;
      if (Number.isFinite(e.data.usage?.outputTokens)) step().o = e.data.usage.outputTokens;
    }
    if (e.type === "action.result" && TOOLS.has(e.data.result?.toolName) && e.data.result.callId) t.tools[e.data.result.callId] = e.data.result.toolName;
    const done = { "turn.completed": "completed", "turn.failed": "failed", "turn.cancelled": "cancelled" }[e.type];
    if (done) { t.status = done; t.end = at; }
  }
  if (!events) unreadable++;
  turns.push(...byId.values());
  const list = points.get(o.profile_id) ?? [];
  for (const t of byId.values()) list.push(Date.parse(t.start), ...(t.end ? [Date.parse(t.end)] : []));
  points.set(o.profile_id, list);
  console.log(`session ${owners.indexOf(o) + 1}: ${o.staff ? "staff " : "member"} ${String(byId.size).padStart(3)} messages, ${events} events`);
}

const visits = [];
for (const [profile, times] of points) {
  let v = null;
  for (const t of times.sort((a, b) => a - b)) {
    if (!v || t - v.end > VISIT_MS) visits.push((v = { profile, start: t, end: t, ms: 0 }));
    else { if (t - v.end <= GAP_MS) v.ms += t - v.end; v.end = t; }
  }
}
console.log(`${turns.length} messages, ${visits.length} estimated visits, ${Math.round(visits.reduce((n, v) => n + v.ms, 0) / 60_000)} minutes, ${unreadable} unreadable sessions`);

if (WRITE) {
  await db.query("begin");
  for (const t of turns)
    await db.query(
      `insert into steward_turns (session_id, turn_id, profile_id, started_at, finished_at, status, steps, tools, is_staff)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (session_id, turn_id) do nothing`,
      [t.s.session_id, t.id, t.s.profile_id, t.start, t.end, t.status, t.steps, t.tools, t.s.staff],
    );
  await db.query("delete from steward_visits where estimated");
  for (const v of visits) {
    // Never on top of time that was really measured.
    await db.query(
      `insert into steward_visits (profile_id, started_at, last_seen_at, chat_seconds, is_staff, estimated)
       select $1,$2,$3,$4,$5,true where not exists (select 1 from steward_visits where profile_id=$1 and not estimated and started_at <= $3 and last_seen_at >= $2)`,
      [v.profile, new Date(v.start), new Date(v.end), Math.round(v.ms / 1000), staffOf.get(v.profile)],
    );
  }
  // Chats that never reached the member's own list, and "last active" dates that never moved.
  await db.query(`insert into steward_conversations (profile_id, session_id, title, started_at, last_active_at)
    select profile_id, session_id, 'New conversation', min(started_at), max(coalesce(finished_at, started_at)) from steward_turns group by 1,2
    on conflict (session_id) do update set last_active_at = greatest(steward_conversations.last_active_at, excluded.last_active_at)
    where steward_conversations.profile_id = excluded.profile_id`);
  await db.query("commit");
  console.log("saved");
}
await db.end();
