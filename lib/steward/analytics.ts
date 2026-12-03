import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { buildReport, type DecisionRow, type Input, type PersonRow, type TurnRow, type VisitRow } from "@/lib/steward/analytics-core";

// Loads usage rows for Steward Analytics. Super Admin only; every caller checks.
// Selects times, counts and names of people. Never titles, messages or wording.

const PAGE = 1000; // PostgREST returns at most this many rows per request.

async function every<T>(table: string, columns: string, order: string[], filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let q: any = createSupabaseAdminClient().from(table).select(columns);
    if (filter) q = filter(q);
    for (const column of order) q = q.order(column);
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < PAGE) return out;
  }
}

const planFor = (benefits: Set<string>) => (benefits.has("premium") ? "Premium" : benefits.has("full_acquisition") ? "Full Blueprint" : "Free");

export async function loadStewardUsage(): Promise<Input> {
  const now = Date.now();
  const [visits, turns, receipts, entitlements] = await Promise.all([
    every<VisitRow>("steward_visits", "id, profile_id, started_at, last_seen_at, chat_seconds, blueprint_seconds, more_seconds, device, is_staff, estimated", ["id"]),
    every<TurnRow>("steward_turns", "profile_id, session_id, turn_id, started_at, finished_at, status, steps, tools, is_staff", ["session_id", "turn_id"]),
    every<DecisionRow>("steward_write_receipts", "id, profile_id, operation, created_at", ["id"], (q) =>
      q.eq("persistence_status", "confirmed").in("operation", ["blueprint.approve", "blueprint.decline", "blueprint.revise"]),
    ),
    every<{ user_id: string; benefit: string; source: string; starts_at: string | null; ends_at: string | null }>(
      "steward_entitlements", "id, user_id, benefit, source, starts_at, ends_at", ["id"], (q) => q.is("revoked_at", null),
    ),
  ]);

  const live = entitlements.filter((e) => (!e.starts_at || Date.parse(e.starts_at) <= now) && (!e.ends_at || Date.parse(e.ends_at) > now));
  const ids = [...new Set([...visits.map((v) => v.profile_id), ...turns.map((t) => t.profile_id), ...live.map((e) => e.user_id)])];
  const profiles: { id: string; first_name: string | null; last_name: string | null; email: string; role: string }[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await createSupabaseAdminClient().from("profiles").select("id, first_name, last_name, email, role").in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`profiles: ${error.message}`);
    profiles.push(...((data ?? []) as typeof profiles));
  }
  const people: PersonRow[] = profiles.map((p) => {
    const mine = live.filter((e) => e.user_id === p.id);
    return {
      id: p.id,
      name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.email,
      email: p.email,
      plan: planFor(new Set(mine.map((e) => e.benefit))),
      paying: !["super_admin", "admin"].includes(p.role) && mine.some((e) => e.source === "purchase"),
    };
  });
  return { visits, turns, decisions: receipts.map((r) => ({ ...r, operation: r.operation.replace("blueprint.", "") })), people };
}

export async function getStewardReport(days: number, includeStaff = false) {
  return buildReport(await loadStewardUsage(), { days, now: Date.now(), includeStaff });
}
