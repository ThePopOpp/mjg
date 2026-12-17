// Pure helpers for email template version history (no server imports, so they
// can be unit-tested and used in client components).

export const TRACKED_FIELDS = ["name", "subject", "preheader", "html_body", "text_body", "category", "status"] as const;
export type TrackedField = (typeof TRACKED_FIELDS)[number];
export type TemplateSnapshot = Partial<Record<TrackedField, string | null>>;

const FIELD_LABELS: Record<TrackedField, string> = {
  name: "Name",
  subject: "Subject",
  preheader: "Preview text",
  html_body: "Body",
  text_body: "Plain text",
  category: "Category",
  status: "Status",
};

const SOURCE_LABELS: Record<string, string> = {
  dashboard: "Dashboard",
  restore: "Restore",
  baseline: "Original",
  shepherd: "Shepherd",
  claude: "Claude",
  chatgpt: "ChatGPT",
  other: "Other",
};

const norm = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** Tracked fields that differ between two snapshots. With no previous snapshot, nothing is "changed". */
export function changedFields(prev: TemplateSnapshot | null | undefined, next: TemplateSnapshot): TrackedField[] {
  if (!prev) return [];
  return TRACKED_FIELDS.filter((f) => norm(prev[f]) !== norm(next[f]));
}

export function sourceLabel(source: string | null | undefined): string {
  if (!source) return "Other";
  return SOURCE_LABELS[source.toLowerCase()] ?? source;
}

/** One-line summary of a version, e.g. "Subject and body changed". */
export function describeVersion(v: { version_number: number; changed_fields?: string[] | null; source?: string | null; note?: string | null; status?: string | null }): string {
  if (v.source === "baseline") return "Original version";
  if (v.note && /^Restored from v\d+$/.test(v.note)) return v.note;
  const fields = (v.changed_fields ?? []).filter((f): f is TrackedField => f in FIELD_LABELS);
  if (!fields.length) return v.version_number === 1 ? v.note || "Created" : v.note || "Saved";
  if (fields.length === 1 && fields[0] === "status") return `Status changed to ${v.status ?? "?"}`;
  const names = fields.map((f) => FIELD_LABELS[f].toLowerCase());
  const text = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} changed`;
}
