"use client";

import { AlertTriangle, ExternalLink, Plus, Trash2, X } from "lucide-react";
import { BlockIcon } from "@/components/automations/block-icon";
import { outLabel } from "@/components/automations/flow-node";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DAYS, RULE_KINDS, blockDef, outputsOf, type ConditionRule, type Flow, type FlowNode, type Issue, type RuleKind } from "@/lib/automations/schema";
import { cn } from "@/lib/utils";

// The right panel: the selected block's settings and where each output goes; with
// nothing selected, the automation's own settings and the Checks list.

export type BuilderOptions = {
  templates: { id: string; name: string; status: string }[];
  tags: string[];
  formTypes: string[];
  offerKeys: string[];
};

export type AutomationSettings = { enrollment: "once" | "every_time"; daily_cap: number; description: string | null };

const selectClass = "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function Heading({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Configuration</p>
      <p className="text-base font-semibold">{title}</p>
      <p className="text-sm text-muted-foreground">{sub}</p>
    </div>
  );
}

export function IssueList({ issues, onSelect }: { issues: Issue[]; onSelect?: (id: string | null) => void }) {
  if (!issues.length) return null;
  return (
    <ul className="space-y-1.5">
      {issues.map((i, k) => (
        <li key={k}>
          <button type="button" disabled={!onSelect || !i.node} onClick={() => i.node && onSelect?.(i.node)}
            className={cn("flex w-full items-start gap-2 rounded-md border px-2.5 py-2 text-left text-xs", i.level === "error" ? "border-destructive/40 bg-destructive/5" : "bg-muted/40", onSelect && i.node && "hover:bg-muted")}>
            <AlertTriangle className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", i.level === "error" ? "text-destructive" : "text-amber-500")} />
            <span>{i.message}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ConfigPanel({ flow, selected, issues, options, settings, onChange, onSelect, onSettings }: {
  flow: Flow; selected: FlowNode | null; issues: Issue[]; options: BuilderOptions; settings: AutomationSettings;
  onChange: (update: (f: Flow) => Flow) => void; onSelect: (id: string | null) => void; onSettings: (patch: Partial<AutomationSettings>) => void;
}) {
  if (!selected) return <FlowSettings flow={flow} issues={issues} settings={settings} onChange={onChange} onSelect={onSelect} onSettings={onSettings} />;
  return <BlockSettings key={selected.id} flow={flow} node={selected} options={options} issues={issues.filter((i) => i.node === selected.id)} onChange={onChange} onSelect={onSelect} />;
}

function FlowSettings({ flow, issues, settings, onChange, onSelect, onSettings }: {
  flow: Flow; issues: Issue[]; settings: AutomationSettings;
  onChange: (u: (f: Flow) => Flow) => void; onSelect: (id: string | null) => void; onSettings: (patch: Partial<AutomationSettings>) => void;
}) {
  const set = (patch: Partial<Flow["settings"]>) => onChange((f) => ({ ...f, settings: { ...f.settings, ...patch } }));
  return (
    <div className="space-y-5 p-4">
      <Heading title="Automation settings" sub="Select a block on the canvas to change it." />
      <Field label="Name">
        <Input value={flow.name} maxLength={80} onChange={(e) => onChange((f) => ({ ...f, name: e.target.value }))} />
      </Field>
      <Field label="Who can enter" hint="Once per person is safest: nobody gets the same series twice.">
        <select className={selectClass} value={settings.enrollment} onChange={(e) => onSettings({ enrollment: e.target.value as AutomationSettings["enrollment"] })}>
          <option value="once">Once per person</option>
          <option value="every_time">Every time the trigger happens</option>
        </select>
      </Field>
      <Field label="Daily send limit" hint="Emails + texts per day. When reached, people wait and continue later.">
        <Input type="number" min={1} max={5000} value={settings.daily_cap} onChange={(e) => onSettings({ daily_cap: Number(e.target.value) || 1 })} />
      </Field>
      <Field label="Time zone">
        <Input value={flow.settings.timezone} maxLength={60} onChange={(e) => set({ timezone: e.target.value })} placeholder="America/Phoenix" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Quiet from"><Input type="time" value={flow.settings.quietStart} onChange={(e) => set({ quietStart: e.target.value })} /></Field>
        <Field label="Quiet until"><Input type="time" value={flow.settings.quietEnd} onChange={(e) => set({ quietEnd: e.target.value })} /></Field>
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">Texts are never sent during quiet hours; they wait until morning.</p>
      <Field label="Notes (optional)">
        <Textarea rows={3} value={settings.description ?? ""} onChange={(e) => onSettings({ description: e.target.value })} placeholder="What this automation is for" />
      </Field>
      <div className="space-y-2">
        <p className="text-sm font-medium">Checks</p>
        {issues.length ? <IssueList issues={issues} onSelect={onSelect} /> : <p className="text-sm text-muted-foreground">No problems found.</p>}
      </div>
    </div>
  );
}

const RULE_KIND_LABEL: Record<RuleKind, string> = {
  has_tag: "Has tag", not_has_tag: "Doesn't have tag", field_equals: "Field equals", field_contains: "Field contains",
  field_empty: "Field is empty", field_not_empty: "Field is filled in", email_ok: "Can be emailed", sms_ok: "Can be texted", step_output: "An earlier step's result",
};

const FIELD_SUGGESTIONS = ["subject.first_name", "subject.phone", "trigger.stage", "trigger.lowest_layer", "trigger.form_type", "trigger.role", "trigger.offer_key", "trigger.interest"];

function TemplateField({ value, options, onChange }: { value: string; options: BuilderOptions; onChange: (v: string) => void }) {
  const current = options.templates.find((t) => t.id === value);
  const usable = options.templates.filter((t) => t.status !== "archived");
  return (
    <div className="space-y-2">
      <Field label="Email template" hint="Your existing templates, sent exactly as they are. Edit them in the template editor.">
        <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a template…</option>
          {["active", "draft"].map((status) => (
            <optgroup key={status} label={status === "active" ? "Active templates" : "Draft templates"}>
              {usable.filter((t) => t.status === status).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </optgroup>
          ))}
          {current?.status === "archived" ? <option value={current.id}>{current.name} (archived — can't send)</option> : null}
        </select>
      </Field>
      {value ? (
        <a href={`/dashboard/emails/editor?id=${value}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-[#8a6430] underline underline-offset-2">
          Open this template <ExternalLink className="h-3 w-3" />
        </a>
      ) : null}
    </div>
  );
}

function TagField({ value, tags, onChange, label = "Tag" }: { value: string; tags: string[]; onChange: (v: string) => void; label?: string }) {
  return (
    <Field label={label} hint="Pick an existing tag or type a new one.">
      <Input list="automation-tags" value={value} onChange={(e) => onChange(e.target.value)} placeholder="e.g. facilitator" />
      <datalist id="automation-tags">{tags.map((t) => <option key={t} value={t} />)}</datalist>
    </Field>
  );
}

function RulesEditor({ rules, onChange, flow, nodeId }: { rules: ConditionRule[]; onChange: (r: ConditionRule[]) => void; flow: Flow; nodeId: string }) {
  const update = (i: number, patch: Partial<ConditionRule>) => onChange(rules.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const nextOut = () => { for (let n = 1; n < 50; n++) if (!rules.some((r) => r.out === `rule_${n}`)) return `rule_${n}`; return `rule_${Date.now() % 1000}`; };
  const earlier = flow.nodes.filter((n) => n.id !== nodeId && !blockDef(n.type).trigger);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Rules <span className="font-normal text-muted-foreground">(checked in order; first match wins)</span></p>
      {rules.map((r, i) => {
        const needsField = r.kind.startsWith("field_") || r.kind === "step_output";
        const needsValue = ["has_tag", "not_has_tag", "field_equals", "field_contains", "step_output"].includes(r.kind);
        return (
          <div key={r.out} className="space-y-2 rounded-lg border p-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground">If</span>
              <select className={cn(selectClass, "h-8")} value={r.kind} onChange={(e) => update(i, { kind: e.target.value as RuleKind })}>
                {RULE_KINDS.map((k) => <option key={k} value={k}>{RULE_KIND_LABEL[k]}</option>)}
              </select>
              <Button type="button" size="icon" variant="ghost" aria-label="Remove rule" disabled={rules.length === 1} onClick={() => onChange(rules.filter((_, k) => k !== i))}><X className="h-3.5 w-3.5" /></Button>
            </div>
            {needsField ? (
              r.kind === "step_output" ? (
                <select className={cn(selectClass, "h-8")} value={r.field ?? ""} onChange={(e) => update(i, { field: e.target.value })}>
                  <option value="">Which step…</option>
                  {earlier.map((n) => <option key={n.id} value={n.id}>{n.label || blockDef(n.type).label} ({n.id})</option>)}
                </select>
              ) : (
                <>
                  <Input className="h-8" list="automation-fields" value={r.field ?? ""} onChange={(e) => update(i, { field: e.target.value })} placeholder="trigger.stage" />
                  <datalist id="automation-fields">{FIELD_SUGGESTIONS.map((f) => <option key={f} value={f} />)}</datalist>
                </>
              )
            ) : null}
            {needsValue ? (
              r.kind === "step_output" ? (
                <select className={cn(selectClass, "h-8")} value={r.value ?? ""} onChange={(e) => update(i, { value: e.target.value })}>
                  <option value="">Result…</option>
                  {(() => { const n = flow.nodes.find((x) => x.id === r.field); return n ? outputsOf(n).map((o) => <option key={o} value={o}>{outLabel(n, o)}</option>) : null; })()}
                </select>
              ) : (
                <Input className="h-8" list={r.kind.includes("tag") ? "automation-tags" : undefined} value={r.value ?? ""} onChange={(e) => update(i, { value: e.target.value })} placeholder={r.kind.includes("tag") ? "tag name" : "value"} />
              )
            ) : null}
          </div>
        );
      })}
      <Button type="button" size="sm" variant="outline" disabled={rules.length >= 8} onClick={() => onChange([...rules, { out: nextOut(), kind: "has_tag", value: "" }])}><Plus className="h-3.5 w-3.5" /> Add rule</Button>
      <p className="text-xs text-muted-foreground">Anyone who matches no rule takes the <strong>Otherwise</strong> path.</p>
    </div>
  );
}

function BlockForm({ node, flow, options, setConfig }: { node: FlowNode; flow: Flow; options: BuilderOptions; setConfig: (c: Record<string, unknown>) => void }) {
  const c = node.config as Record<string, any>;
  const set = (patch: Record<string, unknown>) => setConfig({ ...c, ...patch });
  switch (node.type) {
    case "trigger.account_created":
      return (
        <Field label="Which accounts">
          <select className={selectClass} value={c.role ?? "any"} onChange={(e) => set({ role: e.target.value })}>
            <option value="any">Participants and facilitators</option>
            <option value="participant">Participants only</option>
            <option value="facilitator">Facilitators only</option>
          </select>
        </Field>
      );
    case "trigger.form_submitted":
      return (
        <Field label="Which form">
          <select className={selectClass} value={c.formType ?? ""} onChange={(e) => set({ formType: e.target.value })}>
            <option value="">Any website form</option>
            {options.formTypes.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </Field>
      );
    case "trigger.purchase_completed":
      return (
        <Field label="Which offer" hint="Leave empty for any paid order.">
          <Input list="automation-offers" value={c.offerKey ?? ""} onChange={(e) => set({ offerKey: e.target.value })} />
          <datalist id="automation-offers">{options.offerKeys.map((o) => <option key={o} value={o} />)}</datalist>
        </Field>
      );
    case "trigger.tag_added":
    case "tag.add":
    case "tag.remove":
      return <TagField value={c.tag ?? ""} tags={options.tags} onChange={(v) => set({ tag: v })} />;
    case "email.send":
      return <TemplateField value={c.templateId ?? ""} options={options} onChange={(v) => set({ templateId: v })} />;
    case "sms.send":
      return (
        <Field label="Text message" hint={`${String(c.text ?? "").length}/640 · {{first_name}} fills in their name. Only sent to people who opted in, outside quiet hours.`}>
          <Textarea rows={5} maxLength={640} value={c.text ?? ""} onChange={(e) => set({ text: e.target.value })} />
        </Field>
      );
    case "notify.staff":
      return (
        <div className="space-y-4">
          <Field label="Notification" hint="Shows in the dashboard bell. {{first_name}}, {{email}} and {{trigger.…}} fill in.">
            <Textarea rows={3} maxLength={500} value={c.message ?? ""} onChange={(e) => set({ message: e.target.value })} />
          </Field>
          <Field label="Also email (optional)"><Input type="email" value={c.email ?? ""} onChange={(e) => set({ email: e.target.value })} placeholder="team@michaeljgauthier.com" /></Field>
        </div>
      );
    case "wait":
      return (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Wait for"><Input type="number" min={1} max={365} value={c.amount ?? 1} onChange={(e) => set({ amount: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} /></Field>
          <Field label="Unit">
            <select className={selectClass} value={c.unit ?? "days"} onChange={(e) => set({ unit: e.target.value })}>
              <option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option>
            </select>
          </Field>
        </div>
      );
    case "wait_until":
      return (
        <div className="space-y-3">
          <Field label="Time of day" hint={`In ${flow.settings.timezone}.`}><Input type="time" value={c.time ?? "09:00"} onChange={(e) => set({ time: e.target.value })} /></Field>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">On these days <span className="font-normal text-muted-foreground">(none = any day)</span></p>
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d) => {
                const on = (c.days ?? []).includes(d);
                return (
                  <button key={d} type="button" onClick={() => set({ days: on ? c.days.filter((x: string) => x !== d) : [...(c.days ?? []), d] })}
                    className={cn("rounded-md border px-2 py-1 text-xs font-medium capitalize", on ? "border-[#b88a4a] bg-[#b88a4a]/15" : "text-muted-foreground")}>{d}</button>
                );
              })}
            </div>
          </div>
        </div>
      );
    case "condition":
      return <RulesEditor rules={(c.rules ?? []) as ConditionRule[]} onChange={(rules) => set({ rules })} flow={flow} nodeId={node.id} />;
    default:
      return null;
  }
}

function BlockSettings({ flow, node, options, issues, onChange, onSelect }: {
  flow: Flow; node: FlowNode; options: BuilderOptions; issues: Issue[]; onChange: (u: (f: Flow) => Flow) => void; onSelect: (id: string | null) => void;
}) {
  const update = (patch: (n: FlowNode) => FlowNode) => onChange((f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === node.id ? patch(n) : n)) }));
  const isStart = node.id === flow.start;
  const others = flow.nodes.filter((n) => n.id !== node.id && n.id !== flow.start);
  // New settings; links from outputs the block no longer has are dropped.
  const setConfig = (config: Record<string, unknown>) => update((n) => {
    const outs = outputsOf({ ...n, config });
    return { ...n, config, next: Object.fromEntries(Object.entries(n.next).filter(([out]) => outs.includes(out))) };
  });
  const def = blockDef(node.type);

  return (
    <div className="space-y-5 p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted"><BlockIcon type={node.type} className="h-4 w-4" /></span>
        <Heading title={def.label} sub={def.description} />
      </div>
      <Field label="Block label"><Input value={node.label} maxLength={80} placeholder={def.label} onChange={(e) => update((n) => ({ ...n, label: e.target.value }))} /></Field>
      <BlockForm node={node} flow={flow} options={options} setConfig={setConfig} />
      {isStart ? <p className="text-xs text-muted-foreground">The trigger decides who enters. To use a different trigger, drag one from Triggers onto the canvas; it replaces this one.</p> : null}

      {outputsOf(node).length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Where each output goes</p>
          {outputsOf(node).map((out) => (
            <div key={out} className="grid grid-cols-[7rem_1fr] items-center gap-2 text-sm">
              <span className="truncate text-muted-foreground" title={outLabel(node, out)}>{outLabel(node, out)}</span>
              <select className={selectClass} aria-label={`Where "${outLabel(node, out)}" goes`} value={node.next[out] ?? ""} onChange={(e) => update((n) => {
                const next = { ...n.next };
                if (e.target.value) next[out] = e.target.value; else delete next[out];
                return { ...n, next };
              })}>
                <option value="">Not connected (ends)</option>
                {others.map((o) => <option key={o.id} value={o.id}>{o.label || blockDef(o.type).label} ({o.id})</option>)}
              </select>
            </div>
          ))}
        </div>
      )}

      {issues.length > 0 && <div className="space-y-2"><p className="text-sm font-medium">Checks</p><IssueList issues={issues} /></div>}

      {!isStart && (
        <Button variant="destructive" size="sm" onClick={() => {
          onChange((f) => ({ ...f, nodes: f.nodes.filter((n) => n.id !== node.id).map((n) => ({ ...n, next: Object.fromEntries(Object.entries(n.next).filter(([, to]) => to !== node.id)) })) }));
          onSelect(null);
        }}><Trash2 className="h-4 w-4" /> Delete block</Button>
      )}
    </div>
  );
}
