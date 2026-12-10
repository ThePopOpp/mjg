import { suppressedEmails, suppressEmail } from "@/lib/email/suppression";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseImportCsv, planImport, type ExistingContact, type ImportPlan, type ImportRow } from "./import-plan";

// Safe contact import, saving half. See ./import-plan for the rules. Used by the
// dashboard (Contacts → Import CSV) and the MCP contacts_import tool.

export const MAX_IMPORT_ROWS = 5000;

export type ImportOptions = {
  /** Source tag on every row, e.g. "tifp". Also prefixes the per-label tags. */
  sourceTag: string;
  /** Human source written to contacts.source, e.g. "Truth In Financial Planning". */
  sourceLabel: string;
  contactType?: "contact" | "lead";
  actorId: string | null;
};

async function loadExisting(emails: string[]): Promise<Map<string, ExistingContact>> {
  // Older paths stored emails with their original casing, and PostgREST can't
  // filter on lower(email) in bulk, so read every live contact's email (cheap at
  // CRM sizes) and match case-insensitively here. Oldest record wins.
  const db = createSupabaseAdminClient();
  const wanted = new Set(emails.map((e) => e.toLowerCase()));
  const out = new Map<string, ExistingContact>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("contacts")
      .select("id, email, first_name, last_name, phone, company, church, email_opt_in, newsletter_status, tags, created_at")
      .not("email", "is", null)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const c of data ?? []) {
      const key = String(c.email).trim().toLowerCase();
      if (wanted.has(key) && !out.has(key)) out.set(key, c as ExistingContact);
    }
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

export async function buildImportPlan(rows: ImportRow[], opts: Pick<ImportOptions, "sourceTag">): Promise<ImportPlan> {
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`That file has ${rows.length} rows; the limit is ${MAX_IMPORT_ROWS} per import.`);
  const emails = rows.map((r) => r.email).filter((e): e is string => Boolean(e));
  const [existing, suppressed] = await Promise.all([loadExisting(emails), suppressedEmails(emails)]);
  return planImport(rows, existing, suppressed, opts);
}

export async function planFromCsv(csv: string, opts: Pick<ImportOptions, "sourceTag">) {
  const parsed = parseImportCsv(csv);
  if (!parsed.rows.length) throw new Error("The CSV has no rows.");
  if (!parsed.mapped.some((h) => /mail/i.test(h))) throw new Error("The CSV needs an email column.");
  const plan = await buildImportPlan(parsed.rows, opts);
  return { plan, mapped: parsed.mapped, ignored: parsed.ignored };
}

/** A short, human dry-run report (also the MCP preview). */
export function describePlan(plan: ImportPlan, extra: { mapped?: string[]; ignored?: string[] } = {}) {
  const s = plan.summary;
  return {
    summary: s,
    explanation: [
      `${s.create} new contacts, ${s.update} already in MJG (blanks filled, tags added, nothing overwritten), ${s.skipped} skipped.`,
      `Newsletter: ${s.subscribe} subscribed per the file, ${s.unsubscribe} recorded as unsubscribed and suppressed, ${s.keptUnsubscribed} kept unsubscribed (the file said subscribed, but they'd opted out), ${s.noNewsletterPermission} with no newsletter permission.`,
    ],
    mappedColumns: extra.mapped,
    ignoredColumns: extra.ignored,
    skippedRows: plan.rows.filter((r) => r.action === "skip").slice(0, 25).map((r) => ({ line: r.line, email: r.email, reason: r.reason })),
    sample: plan.rows.filter((r) => r.action !== "skip").slice(0, 10).map((r) => ({ line: r.line, email: r.email, action: r.action, newsletter: r.newsletter, tags: r.tags })),
  };
}

export async function saveImport(plan: ImportPlan, opts: ImportOptions) {
  const db = createSupabaseAdminClient();
  const now = new Date().toISOString();
  const type = opts.contactType ?? "contact";
  const newsletterSource = `import:${opts.sourceTag}`;
  const consent: Record<string, unknown>[] = [];
  const results = { created: 0, updated: 0, suppressed: 0, errors: [] as Array<{ line: number; email: string | null; error: string }> };

  const newsletterFields = (n: string) =>
    n === "subscribe"
      ? { newsletter_status: "subscribed", newsletter_status_at: now, newsletter_source: newsletterSource, email_opt_in: true }
      : n === "unsubscribe" || n === "kept_unsubscribed"
        ? { newsletter_status: "unsubscribed", newsletter_status_at: now, email_opt_in: false, email_opt_out_at: now }
        : {};

  // New contacts, in batches.
  const creates = plan.rows.filter((r) => r.action === "create" && r.row);
  for (let i = 0; i < creates.length; i += 200) {
    const batch = creates.slice(i, i + 200);
    const records = batch.map((p) => {
      const r = p.row!;
      return {
        type,
        status: "active",
        email: p.email,
        first_name: r.firstName,
        last_name: r.lastName,
        phone: r.phone,
        company: r.company,
        church: r.church,
        city: r.city,
        state: r.state,
        source: opts.sourceLabel,
        tags: p.tags,
        notes: r.notes,
        custom_fields: { ...r.extra, ...(r.label ? { original_source: r.label } : {}), imported_at: now, import_tag: opts.sourceTag },
        sms_opt_in: false,
        // Not an opt-in: just "hasn't told us to stop". Newsletter permission is separate.
        email_opt_in: true,
        created_by: opts.actorId,
        ...newsletterFields(p.newsletter),
      };
    });
    const { data, error } = await db.from("contacts").insert(records).select("id, email");
    if (error) {
      for (const p of batch) results.errors.push({ line: p.line, email: p.email, error: error.message });
      continue;
    }
    results.created += data?.length ?? 0;
    const idByEmail = new Map((data ?? []).map((d) => [String(d.email), String(d.id)]));
    for (const p of batch) {
      const id = idByEmail.get(p.email!);
      if (id && (p.newsletter === "subscribe" || p.newsletter === "unsubscribe")) consent.push(consentRow(id, p.newsletter, p.row!, opts));
    }
  }

  // Existing contacts: fill blanks, merge tags, apply opt-outs (never opt-ins over an opt-out).
  for (const p of plan.rows.filter((r) => r.action === "update" && r.existingId)) {
    const patch = { ...(p.patch ?? {}), ...newsletterFields(p.newsletter), updated_at: now };
    const { error } = await db.from("contacts").update(patch).eq("id", p.existingId!);
    if (error) {
      results.errors.push({ line: p.line, email: p.email, error: error.message });
      continue;
    }
    results.updated++;
    if (p.newsletter === "subscribe" || p.newsletter === "unsubscribe") consent.push(consentRow(p.existingId!, p.newsletter, p.row!, opts));
  }

  // Opt-outs from the file go on the suppression list.
  for (const p of plan.rows.filter((r) => r.newsletter === "unsubscribe" && r.email)) {
    await suppressEmail(p.email!, "imported_opt_out", { source: newsletterSource, actorId: opts.actorId });
    results.suppressed++;
  }

  for (let i = 0; i < consent.length; i += 200) {
    const { error } = await db.from("consent_events").insert(consent.slice(i, i + 200));
    if (error) results.errors.push({ line: 0, email: null, error: `Consent records: ${error.message}` });
  }
  return results;
}

function consentRow(contactId: string, newsletter: string, row: ImportRow, opts: ImportOptions) {
  return {
    entity_type: "contact",
    entity_id: contactId,
    channel: "email",
    event_type: newsletter === "subscribe" ? "opt_in" : "opt_out",
    source: "csv_import",
    form_type: "newsletter",
    performed_by: opts.actorId,
    metadata: { import_tag: opts.sourceTag, source: opts.sourceLabel, original_source: row.label, file_line: row.line, note: "Status carried over from the imported list." },
  };
}
