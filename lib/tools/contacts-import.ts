import { describePlan, MAX_IMPORT_ROWS, planFromCsv, saveImport } from "@/lib/contacts/import";
import { slugTag } from "@/lib/contacts/import-plan";
import type { ToolDef } from "./types";

// Bulk contact import through the connector. High risk: the preview is the full
// dry-run report (new / updated / skipped / newsletter outcome), and nothing is
// saved until it's approved with mjg_confirm. Same rules as the dashboard import
// (lib/contacts/import-plan.ts): one contact per email, nothing overwritten,
// nobody re-subscribed, opt-outs suppressed.

type Args = {
  csv?: string;
  rows?: Array<Record<string, unknown>>;
  sourceTag: string;
  sourceLabel?: string;
  type?: "contact" | "lead";
};

function cell(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** rows → CSV text, so both inputs go through the one parser. Exported for tests. */
export function rowsToCsv(rows: Array<Record<string, unknown>>): string {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [headers.map(cell).join(","), ...rows.map((r) => headers.map((h) => cell(r[h])).join(","))].join("\n");
}

function input(args: Args) {
  const sourceTag = slugTag(String(args.sourceTag ?? ""));
  if (!sourceTag) throw new Error("sourceTag is required (e.g. tifp).");
  if (Boolean(args.csv) === Boolean(args.rows?.length)) throw new Error("Send exactly one of csv or rows.");
  if (args.rows && args.rows.length > MAX_IMPORT_ROWS) throw new Error(`At most ${MAX_IMPORT_ROWS} rows per import.`);
  const csv = args.csv ? String(args.csv) : rowsToCsv(args.rows!);
  if (csv.length > 5 * 1024 * 1024) throw new Error("That import is larger than 5 MB.");
  return { csv, sourceTag, sourceLabel: String(args.sourceLabel ?? "").trim().slice(0, 120) || sourceTag, type: args.type === "lead" ? ("lead" as const) : ("contact" as const) };
}

const importTool: ToolDef = {
  name: "contacts_import",
  title: "Import contacts (safe, previewed)",
  description:
    "Imports contacts from a CSV (csv) or a list of objects (rows) with an email per row plus optional name, first/last name, phone, company, church, city, state, source, tags, notes, and a subscription column (subscribed / newsletter / unsubscribed / opted out). " +
    "Matches existing contacts by email (no duplicates), fills blanks only, adds sourceTag (and sourceTag-<source> per row) as tags. " +
    "Never re-subscribes anyone who opted out; opt-outs in the file are suppressed. With no subscription column, people get NO newsletter permission. " +
    "Needs approval: returns the dry-run report first. Then campaigns can target the tag.",
  domain: "crm",
  inputSchema: {
    type: "object",
    properties: {
      csv: { type: "string", description: "CSV text with a header row." },
      rows: { type: "array", items: { type: "object" }, description: "Alternatively, one object per contact (keys like the CSV headers)." },
      sourceTag: { type: "string", description: "Tag for every imported contact, e.g. 'tifp'." },
      sourceLabel: { type: "string", description: "Where they came from, e.g. 'Truth In Financial Planning'." },
      type: { type: "string", enum: ["contact", "lead"], description: "Default contact. Leads feed the outreach pipeline." },
    },
    required: ["sourceTag"],
  },
  risk: "high",
  minRole: "super_admin",
  summarize: (a: Args) => `Import ${a.rows?.length ?? "CSV"} contacts tagged “${a.sourceTag}”`,
  preview: async (args: Args) => {
    const i = input(args);
    const { plan, mapped, ignored } = await planFromCsv(i.csv, { sourceTag: i.sourceTag });
    return { sourceTag: i.sourceTag, sourceLabel: i.sourceLabel, ...describePlan(plan, { mapped, ignored }) };
  },
  run: async (args: Args, ctx) => {
    const i = input(args);
    // Planned again at run time, so anything that changed since the preview is respected.
    const { plan, mapped, ignored } = await planFromCsv(i.csv, { sourceTag: i.sourceTag });
    const saved = await saveImport(plan, { sourceTag: i.sourceTag, sourceLabel: i.sourceLabel, contactType: i.type, actorId: ctx.actorId });
    return { ...describePlan(plan, { mapped, ignored }), saved };
  },
};

export const CONTACT_IMPORT_TOOLS: ToolDef[] = [importTool];
