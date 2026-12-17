// Pure helpers for the automation runner: merge fields, condition rules and
// time-zone maths (waits, quiet hours). No "@/" imports, so they unit-test directly.

import type { ConditionRule } from "./schema";

export type Subject = {
  email?: string | null;
  phone?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  participant_id?: string | null;
  profile_id?: string | null;
  contact_id?: string | null;
};

/** Everything a rule or merge field can read. */
export type RunVars = {
  subject: Subject;
  trigger: Record<string, unknown>;
  /** Output each block took, by block id. */
  steps: Record<string, string>;
  /** Filled by the runner before conditions: tag names, consent. */
  tags?: string[];
  emailOk?: boolean;
  smsOk?: boolean;
};

export function getPath(vars: unknown, path: string): unknown {
  let cur: unknown = vars;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const SHORT: Record<string, string> = {
  first_name: "subject.first_name",
  last_name: "subject.last_name",
  email: "subject.email",
  phone: "subject.phone",
};

/** Fills {{first_name}} (and {{subject.x}} / {{trigger.x}}). Unknown fields become "". first_name falls back to "there". */
export function render(template: string, vars: RunVars): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_m, key: string, fallback?: string) => {
    const value = getPath(vars, SHORT[key] ?? key);
    const s = value === undefined || value === null ? "" : String(value).trim();
    if (s) return s;
    if (fallback !== undefined) return fallback;
    return key === "first_name" ? "there" : "";
  });
}

const norm = (v: unknown) => (v === undefined || v === null ? "" : String(v)).trim().toLowerCase();

export function ruleMatches(rule: ConditionRule, vars: RunVars): boolean {
  const tags = (vars.tags ?? []).map((t) => t.toLowerCase());
  const field = rule.field ? getPath(vars, rule.field) : undefined;
  switch (rule.kind) {
    case "has_tag": return tags.includes(norm(rule.value));
    case "not_has_tag": return !tags.includes(norm(rule.value));
    case "field_equals": return norm(field) === norm(rule.value);
    case "field_contains": return norm(field).includes(norm(rule.value));
    case "field_empty": return norm(field) === "";
    case "field_not_empty": return norm(field) !== "";
    case "email_ok": return vars.emailOk === true;
    case "sms_ok": return vars.smsOk === true;
    case "step_output": return vars.steps[rule.field ?? ""] === rule.value;
    default: return false;
  }
}

/** The first matching rule's output, else "else". */
export function conditionOutput(rules: ConditionRule[], vars: RunVars): string {
  for (const r of rules) if (ruleMatches(r, vars)) return r.out;
  return "else";
}

// ── Time zones ───────────────────────────────────────────────────────────────

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** Local wall-clock parts of an instant in a time zone. */
export function localParts(at: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  const weekday = get("weekday").toLowerCase().slice(0, 3);
  return { year: +get("year"), month: +get("month"), day: +get("day"), hour: +get("hour") % 24, minute: +get("minute"), second: +get("second"), weekday };
}

/** Minutes the zone is ahead of UTC at that instant. */
function offsetMinutes(at: Date, tz: string): number {
  const p = localParts(at, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** The instant a local date/time happens in a zone. */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const first = new Date(guess.getTime() - offsetMinutes(guess, tz) * 60000);
  return new Date(guess.getTime() - offsetMinutes(first, tz) * 60000);
}

const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return { h, m }; };

/** The next moment (after `now`) at local `time` on one of `days` (any day when empty). */
export function nextLocalTime(now: Date, tz: string, time: string, days: readonly string[] = []): Date {
  const { h, m } = hm(time);
  const today = localParts(now, tz);
  for (let add = 0; add <= 8; add++) {
    const base = new Date(Date.UTC(today.year, today.month - 1, today.day + add));
    const candidate = zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), h, m, tz);
    const weekday = DAY_KEYS[base.getUTCDay()];
    if (candidate.getTime() > now.getTime() && (!days.length || days.includes(weekday))) return candidate;
  }
  return new Date(now.getTime() + 86400000);
}

/** When quiet hours end, if `now` is inside them (local time); otherwise null. */
export function quietUntil(now: Date, tz: string, quietStart: string, quietEnd: string): Date | null {
  const p = localParts(now, tz);
  const minutes = p.hour * 60 + p.minute;
  const s = hm(quietStart), e = hm(quietEnd);
  const start = s.h * 60 + s.m, end = e.h * 60 + e.m;
  if (start === end) return null;
  const inside = start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  return inside ? nextLocalTime(now, tz, quietEnd) : null;
}

export function addDelay(now: Date, amount: number, unit: "minutes" | "hours" | "days"): Date {
  const ms = unit === "minutes" ? 60000 : unit === "hours" ? 3600000 : 86400000;
  return new Date(now.getTime() + amount * ms);
}

/** Start of the local day, for daily caps. */
export function startOfLocalDay(now: Date, tz: string): Date {
  const p = localParts(now, tz);
  return zonedTime(p.year, p.month, p.day, 0, 0, tz);
}
