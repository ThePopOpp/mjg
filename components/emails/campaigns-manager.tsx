"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Copy, Eye, Loader2, Mail, Plus, RefreshCw, Save, Send, Trash2, X } from "lucide-react";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Stats = {
  recipients: number; queued: number; sent: number; failed: number; skipped: number; delivered: number; opened: number; clicked: number;
  bounced: number; complained: number; unsubscribed: number; openRate: number; clickRate: number; bounceRate: number; confirmed?: number; checkIns?: number;
};
type Audience = { sources: string[]; requireNewsletter: boolean; tagsAny?: string[]; excludeTags?: string[]; roles?: string[] };
type ListRow = {
  id: string; name: string; subject: string; status: string; scheduled_at: string | null; send_finished_at: string | null;
  created_at: string; audienceSummary: string; stats: Stats | null;
};
type Settings = { mailing_address: string | null; from_name: string; reply_to: string | null };
type Draft = { id?: string; name: string; subject: string; preheader: string; html: string; fromName: string; replyTo: string; audience: Audience };
type Preview = {
  eligible: number; excluded: { suppressed: number; optedOut: number; noPermission: number; duplicates: number }; sample: string[];
  scheduledAt: string | null; testSentAt: string | null; testIsCurrent: boolean; readyToSchedule: boolean; problems: string[]; warnings: string[]; webPreviewUrl: string; audience: string;
};

const EMPTY: Draft = {
  name: "", subject: "", preheader: "", html: "<p>Hi {{first_name|friend}},</p>\n<p></p>", fromName: "", replyTo: "",
  audience: { sources: ["contacts"], requireNewsletter: true, tagsAny: [], excludeTags: [] },
};

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  scheduled: "bg-[#b88a4a]/15 text-[#8a6532]",
  sending: "bg-[#b88a4a]/25 text-[#6f4f22]",
  sent: "bg-[#1f1a14] text-[#f5efe6]",
  cancelled: "bg-muted text-muted-foreground line-through",
  failed: "bg-destructive/15 text-destructive",
};

const fmt = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—");
const tagsText = (t?: string[]) => (t ?? []).join(", ");
const parseTags = (s: string) => [...new Set(s.split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean))];

export function CampaignsManager({
  initialCampaigns, initialSettings, templates, knownTags,
}: { initialCampaigns: ListRow[]; initialSettings: Settings; templates: Array<{ id: string; name: string; subject: string | null }>; knownTags: string[] }) {
  const actionToken = useDashboardActionToken();
  const [campaigns, setCampaigns] = useState(initialCampaigns);
  const [settings, setSettings] = useState(initialSettings);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState<string>("draft");
  const [stats, setStats] = useState<Stats | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [rendered, setRendered] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [testTo, setTestTo] = useState("");
  const [sendAt, setSendAt] = useState("");
  const [count, setCount] = useState<{ eligible: number; excluded: Preview["excluded"] } | null>(null);
  const [tagsAnyText, setTagsAnyText] = useState("");
  const [excludeText, setExcludeText] = useState("");
  const [dirty, setDirty] = useState(false);

  const call = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      const res = await fetch("/api/admin/email/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-mjg-action-token": actionToken },
        body: JSON.stringify({ action, actionToken, ...payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Request failed.");
      return json;
    },
    [actionToken],
  );

  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ kind: "ok", text });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const refreshList = useCallback(async () => {
    const json = await call("list");
    setCampaigns(json.campaigns);
    setSettings(json.settings);
  }, [call]);

  const load = async (id: string) => {
      const json = await call("get", { id });
      const c = json.campaign;
      setDraft({ id: c.id, name: c.name, subject: c.subject, preheader: c.preheader ?? "", html: c.html, fromName: c.from_name ?? "", replyTo: c.reply_to ?? "", audience: c.audience });
      setTagsAnyText(tagsText(c.audience.tagsAny));
      setExcludeText(tagsText(c.audience.excludeTags));
      setStatus(c.status);
      setStats(json.stats);
      setPreview(json.preview);
      setSendAt(c.scheduled_at ? toLocalInput(c.scheduled_at) : "");
      setRendered(null);
      setCount(null);
      setDirty(false);
  };
  const open = (id: string) => run("open", () => load(id));

  const startNew = () => {
    setDraft({ ...EMPTY, audience: { ...EMPTY.audience } });
    setTagsAnyText("");
    setExcludeText("");
    setStatus("draft");
    setStats(null);
    setPreview(null);
    setRendered(null);
    setCount(null);
    setSendAt("");
    setMessage(null);
    setDirty(false);
  };

  const audienceNow = (): Audience | null =>
    draft ? { ...draft.audience, tagsAny: parseTags(tagsAnyText), excludeTags: parseTags(excludeText) } : null;

  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setDirty(true);
  };
  const editAudience = (patch: Partial<Audience>) => {
    setDraft((d) => (d ? { ...d, audience: { ...d.audience, ...patch } } : d));
    setDirty(true);
    setCount(null);
  };

  const save = () =>
    run("save", async () => {
      if (!draft) return;
      const campaign = {
        name: draft.name, subject: draft.subject, preheader: draft.preheader || null, html: draft.html,
        fromName: draft.fromName || null, replyTo: draft.replyTo || null, audience: audienceNow(),
      };
      const json = draft.id ? await call("update", { id: draft.id, campaign }) : await call("create", { campaign });
      await refreshList();
      await load(json.campaign.id);
      return json.campaign.status === "draft" && status === "scheduled" ? "Saved. It was scheduled, so it's back to draft: approve it again." : "Saved.";
    });

  const ensureSaved = () => {
    if (!draft?.id || dirty) throw new Error("Save your changes first.");
    return draft.id;
  };

  const loadTemplate = (templateId: string) =>
    run("template", async () => {
      if (!templateId) return;
      if (draft?.id) {
        await call("update", { id: draft.id, campaign: { templateId } });
        await load(draft.id);
      } else {
        const json = await call("create", { campaign: { name: draft?.name || templates.find((t) => t.id === templateId)?.name, templateId, audience: audienceNow() } });
        await refreshList();
        await load(json.campaign.id);
      }
      return "Template content loaded.";
    });

  const recount = () =>
    run("count", async () => {
      const json = await call("count", { audience: audienceNow() });
      setCount({ eligible: json.eligible, excluded: json.excluded });
    });

  const showRendered = () =>
    run("render", async () => {
      const json = await call("render", { id: ensureSaved() });
      setRendered(json.html);
    });

  const sendTest = () =>
    run("test", async () => {
      const json = await call("test", { id: ensureSaved(), to: testTo });
      await load(draft!.id!);
      const failed = json.results.filter((r: { ok: boolean }) => !r.ok);
      if (failed.length) throw new Error(`Not sent to ${failed.map((r: { email: string; error?: string }) => `${r.email} (${r.error})`).join(", ")}`);
      return `Test sent to ${json.sent} address${json.sent === 1 ? "" : "es"}.`;
    });

  const schedule = (now: boolean) =>
    run("schedule", async () => {
      const id = ensureSaved();
      const when = now ? new Date() : sendAt ? new Date(sendAt) : null;
      if (!when) throw new Error("Pick a send time.");
      const eligible = preview?.eligible ?? 0;
      const ok = window.confirm(`${now ? "Send now" : `Schedule for ${when.toLocaleString()}`} to ${eligible} recipient${eligible === 1 ? "" : "s"}?\n\n${preview?.audience ?? ""}`);
      if (!ok) return;
      await call("schedule", { id, sendAt: when.toISOString() });
      await refreshList();
      await load(id);
      return now ? "Approved: sending starts within about 2 minutes." : `Scheduled for ${when.toLocaleString()}.`;
    });

  const cancel = () =>
    run("cancel", async () => {
      const id = ensureSaved();
      if (!window.confirm("Cancel this campaign? Emails already sent can't be recalled.")) return;
      const json = await call("cancel", { id });
      await refreshList();
      await load(id);
      return `Cancelled. ${json.notSent} not sent; ${json.alreadySent} had already gone out.`;
    });

  const duplicate = () =>
    run("duplicate", async () => {
      const json = await call("duplicate", { id: ensureSaved() });
      await refreshList();
      await load(json.campaign.id);
      return "Copied as a new draft.";
    });

  const remove = () =>
    run("delete", async () => {
      if (!draft?.id) return setDraft(null);
      if (!window.confirm("Delete this campaign? Its history is kept for reporting.")) return;
      await call("delete", { id: draft.id });
      setDraft(null);
      await refreshList();
      return "Deleted.";
    });

  const saveSettings = (next: Settings) =>
    run("settings", async () => {
      const json = await call("settings", { settings: next });
      setSettings(json.settings);
      if (draft?.id) await load(draft.id);
      return "Campaign settings saved.";
    });

  // Keep a sending campaign's numbers fresh.
  useEffect(() => {
    if (!draft?.id || status !== "sending") return;
    const t = setInterval(() => void load(draft.id!).catch(() => undefined), 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id, status]);

  const editable = ["draft", "scheduled", "cancelled", "failed"].includes(status);

  return (
    <div className="space-y-6">
      {!settings.mailing_address ? (
        <div className="rounded-md border border-[#b88a4a]/50 bg-[#b88a4a]/10 p-3 text-sm">
          Add the postal mailing address below before scheduling: it goes in every campaign footer (required by CAN-SPAM).
        </div>
      ) : null}

      {message ? (
        <div className={cn("flex items-start justify-between gap-3 rounded-md border p-3 text-sm", message.kind === "error" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-[#b88a4a]/40 bg-[#b88a4a]/10")}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
        </div>
      ) : null}

      {!draft ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div>
              <CardTitle>Campaigns</CardTitle>
              <CardDescription>Draft → test → approve and schedule. Opted-out, unsubscribed and bounced addresses are always left out.</CardDescription>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => run("refresh", refreshList)} disabled={!!busy}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
              <Button size="sm" onClick={startNew}><Plus className="mr-2 h-4 w-4" />New campaign</Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {campaigns.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">No campaigns yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">Campaign</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium">When</th>
                      <th className="px-4 py-2 text-right font-medium">Sent</th>
                      <th className="px-4 py-2 text-right font-medium">Opened</th>
                      <th className="px-4 py-2 text-right font-medium">Clicked</th>
                      <th className="px-4 py-2 text-right font-medium">Unsub.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map((c) => (
                      <tr key={c.id} className="cursor-pointer border-b last:border-0 hover:bg-muted/50" onClick={() => open(c.id)}>
                        <td className="px-4 py-3">
                          <div className="font-medium">{c.name}</div>
                          <div className="text-xs text-muted-foreground">{c.subject || "(no subject)"} · {c.audienceSummary}</div>
                        </td>
                        <td className="px-4 py-3"><Badge className={cn("border-0 capitalize", STATUS_STYLE[c.status])}>{c.status}</Badge></td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{fmt(c.send_finished_at ?? c.scheduled_at ?? c.created_at)}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{c.stats?.sent ?? "—"}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{c.stats ? `${c.stats.opened} (${c.stats.openRate}%)` : "—"}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{c.stats ? `${c.stats.clicked} (${c.stats.clickRate}%)` : "—"}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{c.stats?.unsubscribed ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2">
                  {draft.id ? draft.name || "Untitled campaign" : "New campaign"}
                  <Badge className={cn("border-0 capitalize", STATUS_STYLE[status])}>{status}</Badge>
                </CardTitle>
                <CardDescription>{editable ? "Merge fields: {{first_name|friend}}, {{email}}. The unsubscribe link and postal address are added automatically." : "This campaign has started sending and can't be edited. Duplicate it to reuse the content."}</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={() => { setDraft(null); void refreshList(); }}>Back to list</Button>
            </CardHeader>
            <CardContent className="space-y-4">
              <fieldset disabled={!editable || !!busy} className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5"><Label>Name (internal)</Label><Input value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder="December newsletter" /></div>
                  <div className="space-y-1.5">
                    <Label>Start from a template</Label>
                    <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" defaultValue="" onChange={(e) => { const v = e.target.value; e.target.value = ""; if (v && (!draft.html.trim() || window.confirm("Replace the current content with this template?"))) void loadTemplate(v); }}>
                      <option value="">Choose a template…</option>
                      {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                </div>
                <div className="space-y-1.5"><Label>Subject</Label><Input value={draft.subject} onChange={(e) => edit({ subject: e.target.value })} placeholder="{{first_name|Friend}}, a quick word about…" /></div>
                <div className="space-y-1.5"><Label>Preheader (inbox preview text)</Label><Input value={draft.preheader} onChange={(e) => edit({ preheader: e.target.value })} /></div>
                <div className="space-y-1.5">
                  <Label>Content (HTML)</Label>
                  <Textarea value={draft.html} onChange={(e) => edit({ html: e.target.value })} className="min-h-[280px] font-mono text-xs" />
                  <p className="text-xs text-muted-foreground">A fragment is wrapped in the branded MJG layout; a full HTML document (e.g. from the Template Editor) is sent as it is.</p>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5"><Label>Sender name</Label><Input value={draft.fromName} onChange={(e) => edit({ fromName: e.target.value })} placeholder={settings.from_name} /></div>
                  <div className="space-y-1.5"><Label>Reply-to</Label><Input value={draft.replyTo} onChange={(e) => edit({ replyTo: e.target.value })} placeholder={settings.reply_to ?? "Default sender"} /></div>
                </div>

                <div className="space-y-3 rounded-md border p-4">
                  <div className="font-medium">Audience</div>
                  <div className="flex flex-wrap gap-4 text-sm">
                    {[["contacts", "Contacts"], ["participants", "Participants"], ["profiles", "Member accounts"]].map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2">
                        <input type="checkbox" checked={draft.audience.sources.includes(key)} onChange={(e) => editAudience({ sources: e.target.checked ? [...draft.audience.sources, key] : draft.audience.sources.filter((s) => s !== key) })} />
                        {label}
                      </label>
                    ))}
                  </div>
                  <div className="space-y-2 text-sm">
                    <label className="flex items-start gap-2">
                      <input type="radio" className="mt-1" checked={draft.audience.requireNewsletter} onChange={() => editAudience({ requireNewsletter: true })} />
                      <span><strong>Newsletter subscribers only</strong> (confirmed newsletter sign-ups; participants who agreed to future updates)</span>
                    </label>
                    <label className="flex items-start gap-2">
                      <input type="radio" className="mt-1" checked={!draft.audience.requireNewsletter} onChange={() => editAudience({ requireNewsletter: false })} />
                      <span><strong>One-time announcement</strong> to everyone selected who hasn&apos;t opted out (e.g. introducing an imported list). Not for regular newsletters.</span>
                    </label>
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-1.5"><Label>Only with any of these tags</Label><Input value={tagsAnyText} onChange={(e) => { setTagsAnyText(e.target.value); setDirty(true); setCount(null); }} placeholder="tifp, newsletter" list="campaign-known-tags" /></div>
                    <div className="space-y-1.5"><Label>Leave out these tags</Label><Input value={excludeText} onChange={(e) => { setExcludeText(e.target.value); setDirty(true); setCount(null); }} list="campaign-known-tags" /></div>
                    <datalist id="campaign-known-tags">{knownTags.map((t) => <option key={t} value={t} />)}</datalist>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <Button type="button" variant="outline" size="sm" onClick={recount} disabled={!!busy}>{busy === "count" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}Count recipients</Button>
                    {count ? <span><strong>{count.eligible}</strong> eligible · removed: {count.excluded.optedOut} opted out, {count.excluded.suppressed} unsubscribed/bounced, {count.excluded.noPermission} no newsletter permission, {count.excluded.duplicates} duplicates</span> : null}
                  </div>
                </div>
              </fieldset>

              <div className="flex flex-wrap gap-2 border-t pt-4">
                {editable ? <Button onClick={save} disabled={!!busy}>{busy === "save" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}Save draft</Button> : null}
                {draft.id ? <Button variant="outline" onClick={showRendered} disabled={!!busy}><Eye className="mr-2 h-4 w-4" />Preview</Button> : null}
                {draft.id ? <Button variant="outline" onClick={duplicate} disabled={!!busy}><Copy className="mr-2 h-4 w-4" />Duplicate</Button> : null}
                {status !== "sending" && status !== "scheduled" ? <Button variant="ghost" className="text-destructive" onClick={remove} disabled={!!busy}><Trash2 className="mr-2 h-4 w-4" />Delete</Button> : null}
              </div>

              {rendered ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm"><span className="font-medium">Preview (shown with the name “Friend”)</span><button type="button" className="text-muted-foreground" onClick={() => setRendered(null)}>Close</button></div>
                  <iframe title="Campaign preview" srcDoc={rendered} sandbox="" className="h-[640px] w-full rounded-md border bg-white" />
                </div>
              ) : null}
            </CardContent>
          </Card>

          <div className="space-y-6">
            {draft.id ? (
              <Card>
                <CardHeader><CardTitle>Approve &amp; send</CardTitle><CardDescription>{preview?.audience}</CardDescription></CardHeader>
                <CardContent className="space-y-4 text-sm">
                  {preview ? (
                    <div className="space-y-1">
                      <div><strong className="text-lg tabular-nums">{preview.eligible}</strong> eligible right now</div>
                      <div className="text-xs text-muted-foreground">Removed: {preview.excluded.optedOut} opted out · {preview.excluded.suppressed} unsubscribed/bounced · {preview.excluded.noPermission} no permission · {preview.excluded.duplicates} duplicates</div>
                    </div>
                  ) : null}

                  {status === "draft" || status === "cancelled" || status === "failed" || status === "scheduled" ? (
                    <>
                      <div className="space-y-1.5">
                        <Label>1. Send a test</Label>
                        <div className="flex gap-2">
                          <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com, …" />
                          <Button variant="outline" onClick={sendTest} disabled={!!busy || !testTo.trim()}>{busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
                        </div>
                        <p className="text-xs text-muted-foreground">{preview?.testSentAt ? `Last test ${fmt(preview.testSentAt)}${preview.testIsCurrent ? "" : " (content changed since: send another)"}` : "No test sent yet."}</p>
                      </div>
                      <div className="space-y-1.5">
                        <Label>2. Approve and schedule</Label>
                        <Input type="datetime-local" value={sendAt} onChange={(e) => setSendAt(e.target.value)} />
                        <div className="flex gap-2">
                          <Button onClick={() => schedule(false)} disabled={!!busy || !sendAt || !preview?.readyToSchedule}><CalendarClock className="mr-2 h-4 w-4" />{status === "scheduled" ? "Reschedule" : "Schedule"}</Button>
                          <Button variant="outline" onClick={() => schedule(true)} disabled={!!busy || !preview?.readyToSchedule}>Send now</Button>
                        </div>
                      </div>
                      {preview?.problems.length ? (
                        <ul className="list-disc space-y-1 pl-5 text-xs text-destructive">{preview.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                      ) : null}
                      {preview?.warnings.length ? (
                        <ul className="list-disc space-y-1 pl-5 text-xs text-[#8a6532]">{preview.warnings.map((p) => <li key={p}>{p}</li>)}</ul>
                      ) : null}
                    </>
                  ) : null}

                  {status === "scheduled" || status === "sending" ? (
                    <div className="space-y-2 rounded-md border border-[#b88a4a]/40 bg-[#b88a4a]/10 p-3">
                      <div>{status === "scheduled" ? `Scheduled for ${fmt(preview?.scheduledAt)}` : "Sending now…"}</div>
                      <Button variant="outline" size="sm" onClick={cancel} disabled={!!busy}>Cancel {status === "sending" ? "the rest" : "campaign"}</Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}

            {stats && stats.recipients > 0 ? (
              <Card>
                <CardHeader><CardTitle>Results</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    {([
                      ["Sent", stats.sent], ["Queued", stats.queued], ["Delivered", stats.delivered], ["Opened", `${stats.opened} (${stats.openRate}%)`],
                      ["Clicked", `${stats.clicked} (${stats.clickRate}%)`], ["Unsubscribed", stats.unsubscribed], ["Bounced", stats.bounced], ["Spam reports", stats.complained],
                      ["Failed", stats.failed], ["Skipped", stats.skipped],
                      ["Joined newsletter", stats.confirmed ?? 0], ["Check-Ins after", stats.checkIns ?? 0],
                    ] as Array<[string, string | number]>).map(([k, v]) => (
                      <div key={k} className="rounded-md border p-2"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>
                    ))}
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">Opens are approximate (some inboxes block tracking images).</p>
                </CardContent>
              </Card>
            ) : null}

            <SettingsCard settings={settings} busy={!!busy} onSave={saveSettings} />
          </div>
        </div>
      )}

      {!draft ? <SettingsCard settings={settings} busy={!!busy} onSave={saveSettings} /> : null}
    </div>
  );
}

function SettingsCard({ settings, busy, onSave }: { settings: Settings; busy: boolean; onSave: (s: Settings) => void }) {
  const [s, setS] = useState(settings);
  useEffect(() => setS(settings), [settings]);
  const changed = useMemo(() => JSON.stringify(s) !== JSON.stringify(settings), [s, settings]);
  return (
    <Card>
      <CardHeader><CardTitle>Campaign settings</CardTitle><CardDescription>Used by every campaign unless a campaign overrides the sender.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5"><Label>Postal mailing address (footer)</Label><Textarea value={s.mailing_address ?? ""} onChange={(e) => setS({ ...s, mailing_address: e.target.value })} rows={2} placeholder="Street, City, State ZIP" /></div>
        <div className="space-y-1.5"><Label>Default sender name</Label><Input value={s.from_name} onChange={(e) => setS({ ...s, from_name: e.target.value })} /></div>
        <div className="space-y-1.5"><Label>Default reply-to</Label><Input value={s.reply_to ?? ""} onChange={(e) => setS({ ...s, reply_to: e.target.value })} placeholder="Default sender address" /></div>
        <Button size="sm" onClick={() => onSave(s)} disabled={busy || !changed}>Save settings</Button>
      </CardContent>
    </Card>
  );
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
