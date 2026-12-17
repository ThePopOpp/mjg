import { AGENT_TOOLS, type AgentTool } from "@/lib/ai-agent/tools";
import type { ToolDef, ToolDomain, ToolRisk } from "./types";

// Lifts Shepherd's existing tools (lib/ai-agent/tools.ts + the Frontend Editor
// tools in lib/website/shepherd-tools.ts) into the shared registry, so Claude
// gets the same 80-odd actions the dashboard agent already has, with the same
// handlers. New tools are written directly against ToolDef (lib/tools/*).
//
// Shepherd only knows "needs confirmation or not". The registry needs a risk
// tier, so confirmation-gated tools default to "write" and the ones below are
// raised to "high": they publish publicly, reach many people, delete, or change
// what happens automatically later.

const HIGH_RISK = new Set([
  "delete_email_template",
  "run_due_journey_emails",
  "set_email_automation",
  "publish_social_post",
  "update_blog_post_status", // can publish, hide or delete a post
  "set_social_automation",
  "website_publish_page",
  "website_page_lifecycle",
  "website_site_wide_replace",
  "website_update_navigation",
  "website_update_global",
]);

/** Tools that change state without Shepherd asking first (its own memory). */
const UNGATED_WRITES = new Set(["remember", "forget"]);

/** Lifted tools that change one known record, so the audit log keeps before/after. */
const RECORDS: Record<string, ToolDef["record"]> = {
  create_contact: { entity: "contact", id: (_a, r) => r?.id },
  update_contact: { entity: "contact", id: (a) => a.id },
};

function riskOf(tool: AgentTool): ToolRisk {
  if (HIGH_RISK.has(tool.name)) return "high";
  if (tool.requiresConfirmation || UNGATED_WRITES.has(tool.name)) return "write";
  return "read";
}

function domainOf(name: string): ToolDomain {
  if (name.startsWith("website_")) return "website";
  if (name === "run_sql_query") return "data";
  if (/dev_request/.test(name)) return "dev";
  if (/blog/.test(name)) return "blog";
  if (/media|brand_kit/.test(name)) return "media";
  if (/cms/.test(name)) return "website";
  if (/social/.test(name)) return "social";
  if (/sms/.test(name)) return "sms";
  if (/call/.test(name)) return "calls";
  if (/email|journey/.test(name)) return "email";
  if (/contact|business_card|booking|form_submission/.test(name)) return "crm";
  if (/participant|pilot|tag|user/.test(name)) return "people";
  if (/project/.test(name)) return "ops";
  if (/training_doc|remember|forget/.test(name)) return "agent";
  return "core";
}

function titleOf(name: string): string {
  const words = name.replace(/^website_/, "website ").replace(/_tool$/, "").split(/[_\s]+/);
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Article tools that are "write" (no approval) through the connector. They may
 * only make and edit drafts: going public, scheduling and editing a live article
 * go through the high-risk blog_publish / blog_update_live (lib/tools/blog.ts).
 */
const DRAFT_ONLY_BLOG = new Set(["create_blog_post", "update_blog_post"]);
const PUBLIC_STATUSES = new Set(["published", "scheduled"]);
const DRAFT_ONLY_NOTE =
  " Through this connector it saves drafts only (status draft or hidden). To publish or schedule, call blog_publish; to edit a published or scheduled article, call blog_update_live. Both need approval. blog_preview_link shows the full article first.";

async function guardDraftOnly(name: string, args: Record<string, any>) {
  if (args.status && PUBLIC_STATUSES.has(String(args.status))) {
    throw new Error(`Publishing needs approval: save it as a draft, then call blog_publish${args.status === "scheduled" ? " with publishAt" : ""}.`);
  }
  if (name === "create_blog_post" && args.publishAt) {
    throw new Error("Set the date when publishing: create the draft without publishAt, then call blog_publish with publishAt.");
  }
  if (name === "update_blog_post") {
    if (args.publishAt) throw new Error("To schedule or change the date, call blog_publish with publishAt (needs approval).");
    const { getBlogPostById } = await import("@/lib/content/blog");
    const post: any = await getBlogPostById(String(args.id));
    if (post && PUBLIC_STATUSES.has(post.status)) {
      throw new Error(`This article is ${post.status}, so readers would see the change. Use blog_update_live (needs approval).`);
    }
  }
}

export function adaptShepherdTool(tool: AgentTool): ToolDef {
  const draftOnly = DRAFT_ONLY_BLOG.has(tool.name);
  return {
    name: tool.name,
    title: titleOf(tool.name),
    description: draftOnly ? tool.description.replace(/ ?Posts default to 'draft'.*$/, "") + DRAFT_ONLY_NOTE : tool.description,
    domain: domainOf(tool.name),
    inputSchema: tool.parameters,
    risk: riskOf(tool),
    minRole: "super_admin",
    summarize: tool.summarize,
    record: RECORDS[tool.name],
    run: async (args, ctx) => {
      if (draftOnly) await guardDraftOnly(tool.name, args ?? {});
      return tool.execute(args, {
        actorId: ctx.actorId,
        actorEmail: ctx.actorEmail,
        source: ctx.via === "mcp" ? ctx.clientLabel || "AI connector" : "Shepherd",
      });
    },
  };
}

/**
 * Shepherd tools NOT offered through the connector because a stricter
 * replacement exists: send_sms → sms_send (requires a recorded opt-in).
 */
const REPLACED = new Set(["send_sms"]);

export const SHEPHERD_TOOLS: ToolDef[] = AGENT_TOOLS.filter((t) => !REPLACED.has(t.name)).map(adaptShepherdTool);
