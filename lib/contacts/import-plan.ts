import { normalizeHeader, parseCSV } from "@/lib/csv";

// Safe contact import, planning half (pure, no database): parse a CSV, then
// decide row by row what will happen. The dashboard import, the MCP
// contacts_import tool and the dry-run report all use this, so the preview is
// exactly what gets saved.
//
// Rules:
//  • One contact per email (case-insensitive): repeats in the file are skipped;
//    an address already in MJG is updated, never duplicated.
//  • Existing details are never overwritten, only blanks filled; tags are merged.
//  • Nobody is ever re-subscribed. A file that says "subscribed" can't override an
//    earlier unsubscribe, a suppression, or an opt-out in MJG.
//  • A file that says "unsubscribed" (or cleaned, bounced, opted out…) is
//    recorded as an opt-out and added to the suppression list.
//  • No subscription column means no newsletter permission: imported people are
//    contacts, not subscribers, until they confirm on /newsletter.

export type FileNewsletter = "subscribed" | "unsubscribed" | "unknown";

export type ImportRow = {
  line: number;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  company: string | null;
  church: string | null;
  city: string | null;
  state: string | null;
  label: string | null; // the file's own "source" column, e.g. "Blog commenter"
  tags: string[];
  notes: string | null;
  newsletter: FileNewsletter;
  extra: Record<string, string>;
};

const FIELD: Record<string, keyof ImportRow | "full_name" | "sub_yes" | "sub_no" | "extra"> = {
  "first name": "firstName", firstname: "firstName", first: "firstName", "given name": "firstName",
  "last name": "lastName", lastname: "lastName", last: "lastName", surname: "lastName", "family name": "lastName",
  name: "full_name", "full name": "full_name", fullname: "full_name", "display name": "full_name",
  email: "email", "email address": "email", "e mail": "email",
  phone: "phone", "phone number": "phone", mobile: "phone", cell: "phone",
  company: "company", organization: "company", organisation: "company",
  church: "church", "church name": "church",
  city: "city", state: "state", province: "state",
  source: "label", "signup source": "label", origin: "label",
  tags: "tags", tag: "tags", groups: "tags",
  notes: "notes", note: "notes",
  // Subscription columns. "Yes" in these means subscribed…
  subscribed: "sub_yes", newsletter: "sub_yes", "newsletter status": "sub_yes", "subscription status": "sub_yes",
  "email opt in": "sub_yes", "opt in": "sub_yes", "opted in": "sub_yes", "marketing consent": "sub_yes", "email marketing": "sub_yes",
  // A plain "status" column is NOT read as a subscription: "active" in a CRM export
  // means an active record, not newsletter permission. It's kept as extra data.
  // …and "yes" in these means unsubscribed.
  unsubscribed: "sub_no", "opted out": "sub_no", "opt out": "sub_no", "do not email": "sub_no", "email opt out": "sub_no",
};

const YES = new Set(["yes", "y", "true", "1", "subscribed", "active", "opted in", "opt in", "confirmed", "member"]);
// Anything else in a subscription column (no, unsubscribed, cleaned, bounced,
// pending, transactional…) is treated as NOT subscribed. Explicit opt-out words
// mark an opt-out; a bare "no" is unknown (never subscribed, not an opt-out).
const OPT_OUT = new Set(["unsubscribed", "cleaned", "bounced", "opted out", "opt out", "complained", "spam", "do not email", "archived"]);

/** What a subscription cell says. Exported for tests. */
export function readSubscription(kind: "sub_yes" | "sub_no", raw: string): FileNewsletter {
  const v = raw.trim().toLowerCase();
  if (!v) return "unknown";
  if (kind === "sub_no") return YES.has(v) ? "unsubscribed" : "unknown";
  if (YES.has(v)) return "subscribed";
  if (OPT_OUT.has(v)) return "unsubscribed";
  return "unknown";
}

const clip = (v: string | undefined, max: number) => {
  const t = (v ?? "").trim();
  return t ? t.slice(0, max) : null;
};

export function slugTag(value: string) {
  return value.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 48);
}

export function parseImportCsv(text: string): { rows: ImportRow[]; mapped: string[]; ignored: string[] } {
  const { headers, rows } = parseCSV(text);
  const fields = headers.map((h) => FIELD[normalizeHeader(h)] ?? FIELD[normalizeHeader(h).replace(/\s+/g, "")] ?? null);
  const mapped = headers.filter((_, i) => fields[i]);
  const ignored = headers.filter((_, i) => !fields[i]);
  const out: ImportRow[] = rows.map((cells, r) => {
    const row: ImportRow = {
      line: r + 2, email: null, firstName: null, lastName: null, phone: null, company: null, church: null, city: null, state: null,
      label: null, tags: [], notes: null, newsletter: "unknown", extra: {},
    };
    let fullName: string | null = null;
    fields.forEach((f, i) => {
      const val = cells[i]?.trim() ?? "";
      if (!f) {
        if (val && headers[i]) row.extra[slugTag(headers[i]).replace(/-/g, "_")] = val.slice(0, 500);
        return;
      }
      if (!val) return;
      if (f === "full_name") fullName = val;
      else if (f === "sub_yes" || f === "sub_no") {
        const said = readSubscription(f, val);
        // An opt-out anywhere in the row wins over a "subscribed" elsewhere.
        if (said === "unsubscribed" || (said === "subscribed" && row.newsletter === "unknown")) row.newsletter = said;
      } else if (f === "tags") row.tags = val.split(/[,;|]+/).map((t) => slugTag(t)).filter(Boolean);
      else if (f === "email") row.email = val.toLowerCase();
      else if (f === "notes") row.notes = val.slice(0, 2000);
      else (row as any)[f] = clip(val, 200);
    });
    if (fullName && !row.firstName && !row.lastName) {
      const parts = String(fullName).trim().split(/\s+/);
      // A single word that looks like a handle ("jsmith42") is kept as a first name only.
      row.firstName = clip(parts[0], 80);
      row.lastName = parts.length > 1 ? clip(parts.slice(1).join(" "), 120) : null;
    }
    return row;
  });
  return { rows: out, mapped, ignored };
}

export type ExistingContact = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  company: string | null;
  church: string | null;
  email_opt_in: boolean | null;
  newsletter_status: string | null;
  tags: string[] | null;
};

export type PlannedRow = {
  line: number;
  email: string | null;
  action: "create" | "update" | "skip";
  reason?: string;
  existingId?: string;
  /** What the import does to newsletter permission. */
  newsletter: "subscribe" | "unsubscribe" | "kept_unsubscribed" | "none" | "unchanged";
  tags: string[];
  patch?: Record<string, unknown>;
  row?: ImportRow;
};

export type ImportPlan = {
  rows: PlannedRow[];
  summary: {
    total: number;
    create: number;
    update: number;
    skipped: number;
    invalidEmail: number;
    duplicateInFile: number;
    subscribe: number;
    unsubscribe: number;
    keptUnsubscribed: number;
    noNewsletterPermission: number;
  };
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function planImport(
  rows: ImportRow[],
  existing: Map<string, ExistingContact>,
  suppressed: Map<string, string>,
  opts: { sourceTag: string },
): ImportPlan {
  const seen = new Set<string>();
  const base = slugTag(opts.sourceTag) || "import";
  const planned: PlannedRow[] = [];

  for (const row of rows) {
    const email = row.email && EMAIL_RE.test(row.email) && row.email.length <= 254 ? row.email : null;
    if (!email) {
      planned.push({ line: row.line, email: row.email, action: "skip", reason: "invalid or missing email", newsletter: "unchanged", tags: [] });
      continue;
    }
    if (seen.has(email)) {
      planned.push({ line: row.line, email, action: "skip", reason: "duplicate in file (first row kept)", newsletter: "unchanged", tags: [] });
      continue;
    }
    seen.add(email);

    const tags = [...new Set([base, ...(row.label ? [`${base}-${slugTag(row.label)}`.slice(0, 60)] : []), ...row.tags])];
    const prior = existing.get(email);
    const blocked =
      suppressed.has(email) || prior?.email_opt_in === false || prior?.newsletter_status === "unsubscribed";

    let newsletter: PlannedRow["newsletter"];
    if (row.newsletter === "unsubscribed") newsletter = "unsubscribe";
    else if (row.newsletter === "subscribed") newsletter = blocked ? "kept_unsubscribed" : prior?.newsletter_status === "subscribed" ? "unchanged" : "subscribe";
    else newsletter = prior ? "unchanged" : "none";

    if (!prior) {
      planned.push({ line: row.line, email, action: "create", newsletter, tags, row });
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const [col, val] of [["first_name", row.firstName], ["last_name", row.lastName], ["phone", row.phone], ["company", row.company], ["church", row.church]] as const) {
      if (val && !prior[col]) patch[col] = val;
    }
    const merged = [...new Set([...(prior.tags ?? []), ...tags])];
    if (merged.length !== (prior.tags ?? []).length) patch.tags = merged;
    planned.push({ line: row.line, email, action: "update", existingId: prior.id, newsletter, tags, patch, row });
  }

  const n = (f: (p: PlannedRow) => boolean) => planned.filter(f).length;
  return {
    rows: planned,
    summary: {
      total: rows.length,
      create: n((p) => p.action === "create"),
      update: n((p) => p.action === "update"),
      skipped: n((p) => p.action === "skip"),
      invalidEmail: n((p) => p.reason === "invalid or missing email"),
      duplicateInFile: n((p) => p.reason?.startsWith("duplicate") ?? false),
      subscribe: n((p) => p.newsletter === "subscribe"),
      unsubscribe: n((p) => p.newsletter === "unsubscribe"),
      keptUnsubscribed: n((p) => p.newsletter === "kept_unsubscribed"),
      noNewsletterPermission: n((p) => p.action !== "skip" && (p.newsletter === "none" || p.newsletter === "unchanged")),
    },
  };
}
