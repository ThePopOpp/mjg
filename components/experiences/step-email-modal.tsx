"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, CalendarClock, Check, Copy, CopyPlus, FlaskConical, Link2, Link2Off, Loader2, Maximize2,
  Minimize2, PencilLine, Plus, Trash2, Wand2, X,
} from "lucide-react";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { Choice } from "@/components/automations/pickers";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TimePicker } from "@/components/ui/time-picker";
import { fmt } from "@/components/experiences/automation-views";
import type { StepEmail } from "@/lib/experiences/step-emails";
import { cn } from "@/lib/utils";

// Preview one email from a group's schedule, and act on it: edit the shared template,
// customize it for this group, duplicate, reschedule, share, test, remove, or add another
// email. Used by the experience page and Email Automation, from every schedule view.

type Options = {
  me: { email: string; first_name: string | null };
  templates: { id: string; name: string; category: string | null; status: string }[];
  staff: { email: string; first_name: string | null; name: string }[];
};

/** Arizona has no DST, so a fixed -07:00 is correct all year (same rule as the scheduler). */
const azIso = (date: string, time: string) => `${date}T${/^\d{2}:\d{2}$/.test(time) ? time : "08:00"}:00.000-07:00`;
function azParts(iso: string | null) {
  const d = iso ? new Date(iso) : new Date(Date.now() + 86_400_000);
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

function useApi(experienceId: string) {
  const token = useDashboardActionToken();
  return useCallback(async (init?: { method?: string; body?: Record<string, unknown>; query?: string; url?: string }) => {
    const url = init?.url ?? `/api/admin/experiences/${experienceId}/step-email${init?.query ? `?${init.query}` : ""}`;
    const res = await fetch(url, init?.body
      ? { method: init.method ?? "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actionToken: token, ...init.body }) }
      : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }, [experienceId, token]);
}

function useOptions(experienceId: string, enabled: boolean) {
  const api = useApi(experienceId);
  const [options, setOptions] = useState<Options | null>(null);
  useEffect(() => {
    if (!enabled || options) return;
    api({ query: "options=1" }).then(setOptions).catch(() => setOptions({ me: { email: "", first_name: null }, templates: [], staff: [] }));
  }, [enabled, options, api]);
  return options;
}

type Panel = null | "reschedule" | "test" | "remove" | "customize";

export function StepEmailModal({ experienceId, stepNumber, onClose, onChanged, onAddEmail }: {
  experienceId: string;
  stepNumber: number | null;
  onClose: () => void;
  /** Refresh the schedule after something changed. */
  onChanged: () => void;
  onAddEmail: () => void;
}) {
  const api = useApi(experienceId);
  const open = stepNumber !== null;
  const options = useOptions(experienceId, open);
  const [data, setData] = useState<StepEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [when, setWhen] = useState({ date: "", time: "08:00" });
  const [testTo, setTestTo] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (stepNumber === null) return;
    setError(null);
    try {
      const d: StepEmail = await api({ query: `step=${stepNumber}` });
      setData(d);
      setWhen(azParts(d.step.nextAt));
    } catch (e) { setError((e as Error).message); }
  }, [api, stepNumber]);

  useEffect(() => {
    setData(null); setPanel(null); setNotice(null); setError(null); setCopied(false);
    if (open) void load();
  }, [open, load]);
  useEffect(() => { if (options?.me.email && !testTo) setTestTo(options.me.email); }, [options, testTo]);

  async function act(name: string, body: Record<string, unknown>, done: (result: any) => void | Promise<void>, url?: string) {
    setBusy(name); setError(null); setNotice(null);
    try { await done(await api({ body, url })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  const people = useMemo(() => {
    if (!options) return [];
    const mine = options.me.email;
    return [
      ...(mine ? [{ value: mine, label: `Me (${mine})` }] : []),
      ...options.staff.filter((s) => s.email !== mine).map((s) => ({ value: s.email, label: `${s.name || s.email} (${s.email})` })),
    ];
  }, [options]);

  const t = data?.template;
  const title = t?.name ?? data?.step.label ?? (stepNumber ? `Email ${stepNumber}` : "Email");
  const liveShared = (data?.sharedWith ?? []).filter((g) => g.unsent > 0);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) { setFull(false); onClose(); } }}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0 [&>button.absolute]:hidden",
          full ? "left-0 top-0 h-dvh w-screen max-w-none translate-x-0 translate-y-0 rounded-none sm:max-w-none sm:rounded-none" : "max-h-[92dvh] w-[calc(100vw-1rem)] sm:max-w-3xl",
        )}
      >
        <DialogHeader className="flex-row items-start gap-3 space-y-0 border-b px-4 py-3 text-left">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Email {stepNumber} · {data?.experience.name ?? ""}</p>
            <DialogTitle className="truncate text-base">{title}</DialogTitle>
            <DialogDescription className="text-xs">
              {data ? (
                <>
                  {data.step.unsent ? `Next send ${fmt(data.step.nextAt)} (Arizona)` : data.step.lastSentAt ? `Sent ${fmt(data.step.lastSentAt)}` : "Not queued"}
                  {" · "}{data.step.sent} of {data.step.total} sent
                </>
              ) : "Loading…"}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label={full ? "Exit full page" : "Expand to full page"} onClick={() => setFull((f) => !f)}>
            {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={() => { if (!busy) { setFull(false); onClose(); } }}>
            <X className="h-4 w-4" />
          </Button>
        </DialogHeader>

        {/* Actions: one row, scrolls sideways when narrow */}
        <div className="sidebar-scroll flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-2 [&>*]:shrink-0">
          <Button asChild size="sm" variant="outline" disabled={!t}>
            <a href={t ? `/dashboard/emails/editor?id=${t.id}` : "#"} target="_blank" rel="noreferrer"><PencilLine className="h-4 w-4" /> Edit template</a>
          </Button>
          <Button size="sm" variant="outline" disabled={!t} onClick={() => setPanel(panel === "customize" ? null : "customize")}><Wand2 className="h-4 w-4" /> Customize for this group</Button>
          <Button size="sm" variant="outline" disabled={!t || busy !== null} onClick={() => act("duplicate", { action: "duplicate", step: stepNumber }, (r) => {
            setNotice(`Made a draft copy, "${r.name}". It isn't in any schedule yet.`);
            window.open(`/dashboard/emails/editor?id=${r.id}`, "_blank", "noopener");
          })}>{busy === "duplicate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CopyPlus className="h-4 w-4" />} Duplicate</Button>
          <Button size="sm" variant="outline" disabled={!data?.step.unsent} title={data && !data.step.unsent ? "Everything in this email has been sent" : undefined}
            onClick={() => setPanel(panel === "reschedule" ? null : "reschedule")}><CalendarClock className="h-4 w-4" /> Reschedule</Button>
          {data?.shareUrl ? (
            <>
              <Button size="sm" variant="outline" onClick={async () => { await navigator.clipboard.writeText(data.shareUrl!); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copied" : "Copy share link"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => act("unshare", { action: "unshare", step: stepNumber }, async () => { setNotice("Share link turned off. Anyone with it now sees “not found”."); await load(); })}>
                <Link2Off className="h-4 w-4" /> Turn off link
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" disabled={!t || busy !== null} onClick={() => act("share", { action: "share", step: stepNumber }, async (r) => {
              await navigator.clipboard.writeText(r.url).catch(() => undefined);
              setNotice("Share link copied. Anyone with the link can view this email (with sample data) without signing in.");
              await load();
            })}>{busy === "share" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} Share</Button>
          )}
          <Button size="sm" variant="outline" disabled={!t} onClick={() => setPanel(panel === "test" ? null : "test")}><FlaskConical className="h-4 w-4" /> Test</Button>
          <Button size="sm" variant="outline" onClick={onAddEmail}><Plus className="h-4 w-4" /> Add email</Button>
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={!data} onClick={() => setPanel(panel === "remove" ? null : "remove")}>
            <Trash2 className="h-4 w-4" /> Remove from schedule
          </Button>
        </div>

        {panel ? (
          <div className="shrink-0 space-y-2 border-b bg-muted/40 px-4 py-3 text-sm">
            {panel === "customize" ? (
              <>
                <p>Makes a copy of this template just for <b>{data?.experience.name}</b> and switches this group&apos;s unsent copies of this email to it. Other groups keep the original. Then edit the copy.</p>
                <Button size="sm" disabled={busy !== null} onClick={() => act("customize", { action: "customize", step: stepNumber }, async (r) => {
                  setPanel(null); setNotice(`This group now uses its own copy, "${r.name}". Opening it in the editor.`);
                  window.open(`/dashboard/emails/editor?id=${r.id}`, "_blank", "noopener");
                  await load(); onChanged();
                })}>{busy === "customize" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} Make a copy for this group</Button>
              </>
            ) : null}
            {panel === "reschedule" ? (
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><p className="text-xs font-medium">Date</p><DatePicker value={when.date} onChange={(v) => setWhen((w) => ({ ...w, date: v }))} /></div>
                <div className="space-y-1"><p className="text-xs font-medium">Time (Arizona)</p><TimePicker value={when.time} onChange={(v) => setWhen((w) => ({ ...w, time: v }))} /></div>
                <Button size="sm" disabled={busy !== null || !when.date} onClick={() => act("reschedule",
                  { action: "reschedule", steps: [stepNumber], mode: "anchor", at: azIso(when.date, when.time), updateDefinition: true },
                  async (r) => { setPanel(null); setNotice(r.message ?? "Rescheduled."); await load(); onChanged(); },
                  `/api/admin/experiences/${experienceId}/schedule-bulk`)}>
                  {busy === "reschedule" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />} Move {data?.step.unsent} unsent
                </Button>
              </div>
            ) : null}
            {panel === "test" ? (
              <div className="flex flex-wrap items-center gap-2">
                <Choice className="w-72 max-w-full" ariaLabel="Send test to" value={testTo} options={people} placeholder="Loading staff…" onChange={setTestTo} />
                <Button size="sm" disabled={busy !== null || !testTo} onClick={() => act("test", { action: "test", step: stepNumber, to: testTo }, (r) => { setPanel(null); setNotice(`Test sent to ${r.to} with a [Test] subject.`); })}>
                  {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />} Send test
                </Button>
                <span className="text-xs text-muted-foreground">Staff only. Sample name, real template.</span>
              </div>
            ) : null}
            {panel === "remove" ? (
              <>
                <p>Takes this email out of <b>{data?.experience.name}</b>&apos;s schedule. {data?.step.total ? `Its ${data.step.total - data.step.sent} unsent cop${data.step.total - data.step.sent === 1 ? "y is" : "ies are"} cancelled; ` : ""}{data?.step.sent ? `the ${data.step.sent} already sent stay in the history. ` : ""}The template and other groups aren&apos;t touched.</p>
                <Button size="sm" variant="destructive" disabled={busy !== null} onClick={() => act("remove", { action: "remove", step: stepNumber }, () => { onChanged(); setFull(false); onClose(); })}>
                  {busy === "remove" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Remove from this schedule
                </Button>
              </>
            ) : null}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? <p className="mx-4 mt-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p> : null}
          {notice ? <p className="mx-4 mt-3 rounded-md border bg-[#b88a4a]/10 px-3 py-2 text-sm">{notice}</p> : null}
          {liveShared.length ? (
            <div className="mx-4 mt-3 flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p>
                This template is shared. Editing it also changes the unsent emails in{" "}
                {liveShared.map((g, i) => <span key={g.id}>{i ? ", " : ""}<b>{g.name}</b> ({g.unsent} unsent)</span>)}.
                {" "}To change only this group, use <b>Customize for this group</b>.
              </p>
            </div>
          ) : null}
          {t?.status === "archived" ? (
            <p className="mx-4 mt-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">This template is <b>archived</b>, so it can&apos;t be sent. Restore it in the editor, or pick another with Customize.</p>
          ) : null}
          {data?.preview ? (
            <div className="space-y-2 p-4">
              <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                <p><span className="text-muted-foreground">Subject:</span> <span className="font-medium">{data.preview.subject}</span></p>
                {t?.preheader ? <p className="text-xs text-muted-foreground">Preview text: {t.preheader}</p> : null}
                <p className="text-[11px] text-muted-foreground">Shown with sample data (first name “Friend”).</p>
              </div>
              <iframe title="Email preview" sandbox="" srcDoc={data.preview.html} className={cn("w-full rounded-md border bg-white", full ? "h-[calc(100dvh-15rem)]" : "h-[60dvh]")} />
            </div>
          ) : data && !t ? (
            <p className="p-8 text-center text-sm text-muted-foreground">This email has no template attached.</p>
          ) : !error ? (
            <p className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading preview…</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "Add email": put another template into this group's schedule at a date and time. */
export function AddEmailDialog({ experienceId, open, onOpenChange, onAdded }: {
  experienceId: string; open: boolean; onOpenChange: (o: boolean) => void; onAdded: (message: string) => void;
}) {
  const api = useApi(experienceId);
  const options = useOptions(experienceId, open);
  const [templateId, setTemplateId] = useState("");
  const [when, setWhen] = useState(() => azParts(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setError(null); setWhen(azParts(null)); } }, [open]);

  const groups = useMemo(() => {
    const byCat = new Map<string, { value: string; label: string }[]>();
    for (const t of options?.templates ?? []) {
      const key = t.category || "general";
      byCat.set(key, [...(byCat.get(key) ?? []), { value: t.id, label: t.status === "draft" ? `${t.name} (draft)` : t.name }]);
    }
    return [...byCat.entries()].map(([label, opts]) => ({ label: label.replace(/[-_]/g, " "), options: opts }));
  }, [options]);

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add an email to this schedule</DialogTitle>
          <DialogDescription>Pick any existing template and when it goes out. Everyone in the group gets it at that time (Arizona). Need a new one? Create it in Emails → Templates first.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Email template</p>
            <Choice ariaLabel="Email template" value={templateId} groups={groups} placeholder={options ? "Choose a template" : "Loading templates…"} onChange={setTemplateId} />
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="flex-1 space-y-1.5"><p className="text-sm font-medium">Date</p><DatePicker value={when.date} onChange={(v) => setWhen((w) => ({ ...w, date: v }))} /></div>
            <div className="flex-1 space-y-1.5"><p className="text-sm font-medium">Time (Arizona)</p><TimePicker value={when.time} onChange={(v) => setWhen((w) => ({ ...w, time: v }))} /></div>
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy || !templateId || !when.date} onClick={async () => {
            setBusy(true); setError(null);
            try {
              const r = await api({ body: { action: "add", templateId, at: azIso(when.date, when.time) } });
              onAdded(r.queued ? `Added as email ${r.stepNumber}; queued for ${r.queued} ${r.queued === 1 ? "person" : "people"}.` : `Added as email ${r.stepNumber}. It will be queued when the group launches.`);
              setTemplateId(""); onOpenChange(false);
            } catch (e) { setError((e as Error).message); }
            finally { setBusy(false); }
          }}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add email</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
