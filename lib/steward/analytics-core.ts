// Steward Analytics calculations. Pure: rows in, numbers out. Days are Arizona days.
// Usage only. Nothing here has access to what anyone said.

export type VisitRow = { profile_id: string; started_at: string; last_seen_at: string; chat_seconds: number; blueprint_seconds: number; more_seconds: number; device: string | null; is_staff: boolean; estimated: boolean };
export type TurnRow = { profile_id: string; session_id: string; started_at: string; finished_at: string | null; status: string; steps: Record<string, { m?: string; i?: number; o?: number }> | null; tools: Record<string, string> | null; is_staff: boolean };
export type DecisionRow = { profile_id: string; operation: string; created_at: string };
export type PersonRow = { id: string; name: string; email: string; plan: string; paying: boolean };
export type Input = { visits: VisitRow[]; turns: TurnRow[]; decisions: DecisionRow[]; people: PersonRow[] };
export type Kpi = { current: number; previous: number };

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(iso);
const PHX_OFFSET = 7 * 3_600_000; // Arizona has no daylight saving time.
const phx = (iso: string) => new Date(ms(iso) - PHX_OFFSET);
export const dayOf = (iso: string) => phx(iso).toISOString().slice(0, 10);
export const visitSeconds = (v: VisitRow) => v.chat_seconds + v.blueprint_seconds + v.more_seconds;
const countBy = <T,>(rows: T[], key: (r: T) => string) => {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return m;
};
const unique = <T,>(rows: T[], key: (r: T) => string) => new Set(rows.map(key)).size;

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (seconds > 0 && minutes < 1) return "<1m";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function tokensByModel(turns: TurnRow[]) {
  const m = new Map<string, { model: string; input: number; output: number }>();
  for (const t of turns) {
    for (const s of Object.values(t.steps ?? {})) {
      const row = m.get(s.m ?? "unknown") ?? { model: s.m ?? "unknown", input: 0, output: 0 };
      row.input += s.i ?? 0;
      row.output += s.o ?? 0;
      m.set(row.model, row);
    }
  }
  return [...m.values()].sort((a, b) => b.input + b.output - a.input - a.output);
}

/** Everyone's first use, from all history (not just the chosen dates). */
function firstUse(input: Input) {
  const first = new Map<string, number>();
  for (const r of [...input.visits, ...input.turns]) first.set(r.profile_id, Math.min(first.get(r.profile_id) ?? Infinity, ms(r.started_at)));
  return first;
}

/** Of members whose first use was at least `days` days ago, how many came back on a later day within `days`. */
export function returnRate(input: Input, days: number, now: number) {
  const first = firstUse(input);
  const came = new Set<string>();
  for (const r of [...input.visits, ...input.turns]) {
    const start = first.get(r.profile_id)!;
    if (ms(r.started_at) <= start + days * DAY && dayOf(r.started_at) > dayOf(new Date(start).toISOString())) came.add(r.profile_id);
  }
  const eligible = [...first].filter(([, t]) => now - t >= days * DAY).map(([id]) => id);
  return { eligible: eligible.length, returned: eligible.filter((id) => came.has(id)).length };
}

export function buildReport(all: Input, opts: { days: number; now: number; includeStaff: boolean }) {
  const { days, now } = opts;
  const input: Input = opts.includeStaff
    ? all
    : { ...all, visits: all.visits.filter((v) => !v.is_staff), turns: all.turns.filter((t) => !t.is_staff) };
  const since = now - days * DAY;
  const prev = since - days * DAY;
  const inRange = (iso: string, from: number, to: number) => ms(iso) >= from && ms(iso) < to;
  const first = firstUse(input);
  const decisions = input.decisions.filter((d) => first.has(d.profile_id));

  const slice = (from: number, to: number) => {
    const visits = input.visits.filter((v) => inRange(v.started_at, from, to));
    const turns = input.turns.filter((t) => inRange(t.started_at, from, to));
    return { visits, turns, active: new Set([...visits, ...turns].map((r) => r.profile_id)), seconds: visits.reduce((n, v) => n + visitSeconds(v), 0) };
  };
  const cur = slice(since, now + 1);
  const old = slice(prev, since);
  const kpi = (fn: (s: ReturnType<typeof slice>) => number): Kpi => ({ current: fn(cur), previous: fn(old) });
  const newIn = (from: number, to: number) => [...first.values()].filter((t) => t >= from && t < to).length;

  const dayPeople = new Map<string, Set<string>>();
  for (const r of [...cur.visits, ...cur.turns]) {
    const d = dayOf(r.started_at);
    dayPeople.set(d, (dayPeople.get(d) ?? new Set()).add(r.profile_id));
  }
  const daySeconds = new Map<string, number>();
  for (const v of cur.visits) daySeconds.set(dayOf(v.started_at), (daySeconds.get(dayOf(v.started_at)) ?? 0) + visitSeconds(v));

  const everTurn = new Set(input.turns.map((t) => t.profile_id));
  const approved = new Set(decisions.filter((d) => d.operation === "approve").map((d) => d.profile_id));
  const activeDays = new Map<string, Set<string>>();
  for (const r of [...input.visits, ...input.turns]) activeDays.set(r.profile_id, (activeDays.get(r.profile_id) ?? new Set()).add(dayOf(r.started_at)));
  const lastUse = new Map<string, number>();
  for (const v of input.visits) lastUse.set(v.profile_id, Math.max(lastUse.get(v.profile_id) ?? 0, ms(v.last_seen_at)));
  for (const t of input.turns) lastUse.set(t.profile_id, Math.max(lastUse.get(t.profile_id) ?? 0, ms(t.finished_at ?? t.started_at)));

  const person = new Map(input.people.map((p) => [p.id, p]));
  const members = [...cur.active]
    .map((id) => {
      const visits = cur.visits.filter((v) => v.profile_id === id);
      return {
        id,
        name: person.get(id)?.name ?? "Unknown",
        email: person.get(id)?.email ?? "",
        plan: person.get(id)?.plan ?? "Free",
        firstUsed: new Date(first.get(id) ?? now).toISOString(),
        lastUsed: new Date(lastUse.get(id) ?? now).toISOString(),
        visits: visits.length,
        seconds: visits.reduce((n, v) => n + visitSeconds(v), 0),
        estimated: visits.some((v) => v.estimated),
        messages: cur.turns.filter((t) => t.profile_id === id).length,
        approved: decisions.filter((d) => d.profile_id === id && d.operation === "approve" && inRange(d.created_at, since, now + 1)).length,
      };
    })
    .sort((a, b) => b.seconds - a.seconds || b.messages - a.messages);

  // Everyone with paid access today, whether or not they ever opened Steward.
  const quiet = input.people
    .filter((p) => p.paying && (lastUse.get(p.id) ?? 0) < now - 14 * DAY)
    .map((p) => ({ id: p.id, name: p.name, email: p.email, plan: p.plan, lastUsed: lastUse.has(p.id) ? new Date(lastUse.get(p.id)!).toISOString() : null }));

  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
  const weekdays = countBy(cur.turns, (t) => String(phx(t.started_at).getUTCDay()));
  const hours = countBy(cur.turns, (t) => String(phx(t.started_at).getUTCHours()));
  const tools = countBy(cur.turns.flatMap((t) => Object.values(t.tools ?? {})), (t) => t);
  const decided = countBy(decisions.filter((d) => inRange(d.created_at, since, now + 1)), (d) => d.operation);
  const done = cur.turns.filter((t) => t.status === "completed" && t.finished_at);
  const area = (k: "chat_seconds" | "blueprint_seconds" | "more_seconds") => cur.visits.reduce((n, v) => n + v[k], 0);
  const measured = input.visits.filter((v) => !v.estimated).map((v) => v.started_at).sort();

  return {
    kpis: {
      active: kpi((s) => s.active.size),
      newMembers: { current: newIn(since, now + 1), previous: newIn(prev, since) } as Kpi,
      visits: kpi((s) => s.visits.length),
      seconds: kpi((s) => s.seconds),
      avgSeconds: kpi((s) => (s.visits.length ? Math.round(s.seconds / s.visits.length) : 0)),
      messages: kpi((s) => s.turns.length),
    },
    activeByDay: [...dayPeople].map(([day, set]) => ({ day, value: set.size })),
    minutesByDay: [...daySeconds].map(([day, s]) => ({ day, value: Math.round(s / 60) })),
    members,
    quiet,
    funnel: {
      opened: cur.active.size,
      messaged: [...cur.active].filter((id) => everTurn.has(id)).length,
      returned: [...cur.active].filter((id) => (activeDays.get(id)?.size ?? 0) > 1).length,
      approved: [...cur.active].filter((id) => approved.has(id)).length,
    },
    returning: { d7: returnRate(input, 7, now), d30: returnRate(input, 30, now) },
    weekdays: DAYS.map((label, i) => ({ key: label, value: weekdays.get(String(i)) ?? 0 })),
    hours: [...hours].map(([h, value]) => ({ key: hour(Number(h)), value })).sort((a, b) => b.value - a.value).slice(0, 8),
    tools: {
      blueprint: (tools.get("read_blueprint") ?? 0) + (tools.get("read_blueprint_page") ?? 0),
      assessments: tools.get("read_assessments") ?? 0,
      library: tools.get("search_library") ?? 0,
      suggestions: tools.get("propose_wording") ?? 0,
    },
    decisions: { approved: decided.get("approve") ?? 0, declined: decided.get("decline") ?? 0, edited: decided.get("revise") ?? 0 },
    areas: { chat: area("chat_seconds"), blueprint: area("blueprint_seconds"), more: area("more_seconds") },
    devices: [...countBy(cur.visits.filter((v) => v.device), (v) => v.device!)].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value),
    health: {
      replies: cur.turns.length,
      failed: cur.turns.filter((t) => t.status === "failed").length,
      unfinished: cur.turns.filter((t) => t.status === "started").length,
      avgReplySeconds: done.length ? Math.round(done.reduce((n, t) => n + (ms(t.finished_at!) - ms(t.started_at)) / 1000, 0) / done.length) : null,
      tokens: tokensByModel(cur.turns),
      chats: unique(cur.turns, (t) => t.session_id),
    },
    everUsed: first.size,
    everChats: unique(input.turns, (t) => t.session_id),
    hasEstimates: cur.visits.some((v) => v.estimated),
    measuredSince: measured[0] ?? null,
  };
}
export type StewardReport = ReturnType<typeof buildReport>;

const cell = (v: string | number) => {
  // A leading = + - @ would run as a formula in Excel.
  const s = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function membersCsv(members: StewardReport["members"]): string {
  const head = ["Name", "Email", "Plan", "First used", "Last used", "Visits", "Minutes", "Includes estimated time", "Messages", "Wording approved"];
  const rows = members.map((m) => [m.name, m.email, m.plan, dayOf(m.firstUsed), dayOf(m.lastUsed), m.visits, Math.round(m.seconds / 60), m.estimated ? "Yes" : "No", m.messages, m.approved]);
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
