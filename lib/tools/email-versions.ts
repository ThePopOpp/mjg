import { describeVersion, getTemplateVersion, listTemplateVersions, restoreTemplateVersion, sourceLabel } from "@/lib/email/template-versions";
import type { ToolDef } from "./types";

// Email template version history through the connector. Every template save (dashboard,
// Claude, ChatGPT, Shepherd) is kept, so any edit can be compared and undone.

const ID = { type: "string", description: "Email template id (from list_email_templates)." };

const versions: ToolDef = {
  name: "email_template_versions",
  title: "Email template version history",
  description:
    "Saved versions of one email template, newest first: version number, when, who, where the change came from (Dashboard, Claude, ChatGPT, Shepherd, Restore) and which fields changed.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string }) => {
    const rows = await listTemplateVersions(a.id);
    return {
      current_version: rows[0]?.version_number ?? null,
      versions: rows.map((v) => ({
        version_id: v.id,
        version: v.version_number,
        saved_at: v.created_at,
        by: v.actor_name,
        source: sourceLabel(v.source),
        summary: describeVersion(v),
        subject: v.subject,
        status: v.status,
      })),
    };
  },
};

const versionGet: ToolDef = {
  name: "email_template_version_get",
  title: "One email template version",
  description: "The full content (subject, preview text, HTML and plain text) of one saved version, to compare with the current template.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: ID, version_id: { type: "string" } }, required: ["id", "version_id"] },
  risk: "read",
  minRole: "super_admin",
  run: async (a: { id: string; version_id: string }) => {
    const v = await getTemplateVersion(a.id, a.version_id);
    return {
      version: v.version_number,
      saved_at: v.created_at,
      source: sourceLabel(v.source),
      summary: describeVersion(v),
      name: v.name,
      subject: v.subject,
      preheader: v.preheader,
      status: v.status,
      category: v.category,
      html_body: v.html_body,
      text_body: v.text_body,
    };
  },
};

const restore: ToolDef = {
  name: "email_template_restore_version",
  title: "Restore an email template version",
  description:
    "Makes an earlier version the current template again. Like any template save it is live immediately (automations using this template send the restored version), and it is recorded as a new version, so it can be undone.",
  domain: "email",
  inputSchema: { type: "object", properties: { id: ID, version_id: { type: "string" } }, required: ["id", "version_id"] },
  risk: "write",
  minRole: "super_admin",
  summarize: (a: { id: string; version_id: string }) => `Restore email template ${a.id} to version ${a.version_id}`,
  run: async (a: { id: string; version_id: string }, ctx) => {
    const r = await restoreTemplateVersion(a.id, a.version_id, ctx.actorId);
    return { ok: true, template_id: r.template.id, restored_from_version: r.restoredFrom };
  },
};

export const EMAIL_VERSION_TOOLS: ToolDef[] = [versions, versionGet, restore];
