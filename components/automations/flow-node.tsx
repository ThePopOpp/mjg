"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { AlertTriangle } from "lucide-react";
import { BlockIcon } from "@/components/automations/block-icon";
import { OUT_LABELS, blockDef, outputsOf, type ConditionRule, type FlowNode } from "@/lib/automations/schema";
import { cn } from "@/lib/utils";

// One block on the Automation Canvas: an input handle on top, a short summary, and
// an output chip (with its own handle) for each way out of the block.

export type BlockNodeData = { node: FlowNode; issue?: "error" | "warning"; start: boolean; visited?: boolean; templates: Record<string, string> };
export type BlockNode = Node<BlockNodeData, "block">;

const RULE_TEXT: Record<string, string> = {
  has_tag: "has tag", not_has_tag: "doesn't have tag", field_equals: "=", field_contains: "contains", field_empty: "is empty",
  field_not_empty: "is filled in", email_ok: "can be emailed", sms_ok: "can be texted", step_output: "was",
};

export function ruleLabel(r: ConditionRule): string {
  if (r.kind === "email_ok" || r.kind === "sms_ok") return RULE_TEXT[r.kind];
  if (r.kind === "has_tag" || r.kind === "not_has_tag") return `${RULE_TEXT[r.kind]} ${r.value || "…"}`;
  if (r.kind === "field_empty" || r.kind === "field_not_empty") return `${r.field || "…"} ${RULE_TEXT[r.kind]}`;
  return `${r.field || "…"} ${RULE_TEXT[r.kind]} ${r.value || "…"}`;
}

export function outLabel(n: FlowNode, out: string): string {
  const rule = (n.config as { rules?: ConditionRule[] }).rules?.find((r) => r.out === out);
  if (rule) return ruleLabel(rule);
  return OUT_LABELS[out] ?? out;
}

const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export function summary(n: FlowNode, templates: Record<string, string>): string {
  const c = n.config as Record<string, any>;
  switch (n.type) {
    case "email.send": return c.templateId ? `Template: ${templates[c.templateId] ?? "unknown template"}` : "Choose an email template";
    case "sms.send": return c.text ? `“${c.text}”` : "Write the text";
    case "notify.staff": return c.message ? `“${c.message}”${c.email ? ` · also emails ${c.email}` : ""}` : "Write the notification";
    case "wait": return `For ${c.amount} ${c.amount === 1 ? String(c.unit).replace(/s$/, "") : c.unit}`;
    case "wait_until": return `Until ${c.time}${c.days?.length ? ` on ${c.days.map((d: string) => DAY_NAMES[d] ?? d).join(", ")}` : ""}`;
    case "condition": return `${(c.rules ?? []).length} rule${(c.rules ?? []).length === 1 ? "" : "s"}, first match wins`;
    case "tag.add": return c.tag ? `Adds “${c.tag}”` : "Choose a tag";
    case "tag.remove": return c.tag ? `Removes “${c.tag}”` : "Choose a tag";
    case "trigger.tag_added": return c.tag ? `When someone gets “${c.tag}”` : "Choose a tag";
    case "trigger.form_submitted": return c.formType ? `Form: ${c.formType}` : "Any website form";
    case "trigger.account_created": return c.role && c.role !== "any" ? `New ${c.role} accounts` : "New participant or facilitator accounts";
    case "trigger.purchase_completed": return c.offerKey ? `Offer: ${c.offerKey}` : "Any paid order";
    case "end": return "Finished for this person";
    default: return blockDef(n.type).description;
  }
}

function BlockNodeView({ data, selected }: NodeProps<BlockNode>) {
  const { node, issue, start, visited, templates } = data;
  const outs = outputsOf(node);
  return (
    <div className={cn(
      "w-64 rounded-xl border bg-card text-card-foreground shadow-sm transition-shadow",
      selected ? "border-[#b88a4a] ring-2 ring-[#b88a4a]/25" : "hover:shadow-md",
      issue === "error" && !selected && "border-destructive/60",
      visited === true && "ring-2 ring-[#b88a4a]/70", visited === false && "opacity-40",
    )}>
      {!start && <Handle type="target" position={Position.Top} className="!h-2.5 !w-2.5 !border-2 !border-background !bg-muted-foreground" />}
      <div className="flex items-center gap-2.5 border-b px-3 py-2.5">
        <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", start ? "bg-[#1f1a14] text-[#f3e6cf]" : "bg-muted")}>
          <BlockIcon type={node.type} className="h-3.5 w-3.5" />
        </span>
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{node.label || blockDef(node.type).label}</p>
        {issue && <AlertTriangle className={cn("h-3.5 w-3.5 shrink-0", issue === "error" ? "text-destructive" : "text-amber-500")} aria-label={issue === "error" ? "Has errors" : "Has warnings"} />}
      </div>
      <p className="line-clamp-2 px-3 pt-2 text-xs leading-snug text-muted-foreground">{summary(node, templates)}</p>
      {outs.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-3 pb-3 pt-2">
          {outs.map((out) => {
            const linked = Boolean(node.next[out]);
            return (
              <span key={out} className={cn("relative rounded-md border px-1.5 py-0.5 text-[10px] font-medium", linked ? "bg-muted text-foreground" : "border-dashed text-muted-foreground")}>
                {outLabel(node, out)}
                <Handle type="source" id={out} position={Position.Bottom} className="!-bottom-[5px] !h-2.5 !w-2.5 !border-2 !border-background !bg-[#1f1a14]" />
              </span>
            );
          })}
        </div>
      ) : <div className="pb-3" />}
    </div>
  );
}

export const FlowBlockNode = memo(BlockNodeView);
