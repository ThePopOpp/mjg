"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ReactFlowProvider } from "@xyflow/react";
import {
  AlertTriangle, ArrowLeft, Archive, Braces, CheckCircle2, Download, FlaskConical, History, Loader2, MoreHorizontal, PanelLeftClose, PanelLeftOpen,
  PanelRightClose, PanelRightOpen, Pause, Play, Rocket, Upload, Users, Workflow,
} from "lucide-react";
import { usePanelRef } from "react-resizable-panels";
import { BlockLibrary } from "@/components/automations/block-library";
import { ConfigPanel, IssueList, type AutomationSettings, type BuilderOptions } from "@/components/automations/config-panel";
import { FlowCanvas } from "@/components/automations/flow-canvas";
import { outLabel } from "@/components/automations/flow-node";
import { Choice } from "@/components/automations/pickers";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { blockDef, flowSchema, layoutFlow, newNode, sameFlow, validateFlow, type BlockType, type Flow } from "@/lib/automations/schema";
import { cn } from "@/lib/utils";

// The MJG Automation Canvas studio for one automation: block library, canvas and
// settings. The draft saves itself a moment after each change (with a revision check,
// and a copy in this browser until the save lands). Ported from Redial's Call Tree.

export type StudioInitial = {
  id: string; name: string; status: "draft" | "active" | "paused"; enrollment: "once" | "every_time"; daily_cap: number; description: string | null;
  draft_rev: number; draft: Flow; published: unknown; publishedVersion: number | null; updated_at: string;
  versions: { id: string; version: number; note: string | null; created_at: string }[];
};

type Tracking = { delivered_at: string | null; opened_at: string | null; opens: number; clicked_at: string | null; clicks: number; links: string[]; bounced: boolean; complained: boolean };
type Step = { seq: number; node_id: string; node_type: string; output: string | null; data: Record<string, any>; created_at: string; tracking?: Tracking | null };

/** Delivered / opened / clicked chips for a sent email (from the Resend webhook). */
function TrackingChips({ t }: { t: Tracking | null | undefined }) {
  if (t === undefined) return null;
  const chip = "rounded px-1.5 py-px text-[10px] font-medium";
  if (!t) return <span className={cn(chip, "ml-1 bg-muted text-muted-foreground")} title="No delivery events yet">no activity yet</span>;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
      {t.bounced ? <span className={cn(chip, "bg-destructive/15 text-destructive")}>Bounced</span> : null}
      {t.complained ? <span className={cn(chip, "bg-destructive/15 text-destructive")}>Marked spam</span> : null}
      {t.delivered_at && !t.bounced ? <span className={cn(chip, "bg-muted text-muted-foreground")} title={fmt(t.delivered_at)}>Delivered</span> : null}
      {t.opened_at ? <span className={cn(chip, "bg-[#b88a4a]/15 text-[#8a6d33] dark:text-[#e2ca9a]")} title={`First opened ${fmt(t.opened_at)}`}>Opened{t.opens > 1 ? ` ×${t.opens}` : ""}</span> : null}
      {t.clicked_at ? <span className={cn(chip, "bg-[#b88a4a] text-white")} title={`First clicked ${fmt(t.clicked_at)}${t.links.length ? `\n${t.links.join("\n")}` : ""}`}>Clicked{t.clicks > 1 ? ` ×${t.clicks}` : ""}</span> : null}
    </span>
  );
}
type Run = { id: string; subject: Record<string, any>; status: string; current_node: string | null; resume_at: string | null; is_test: boolean; error: string | null; started_at: string; steps: Step[] };
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type Tab = "visual" | "json";

const backupKey = (id: string) => `automation-draft:${id}`;
const PANES_KEY = "automation-studio:panes";
const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function AutomationStudio({ initial, options, me }: { initial: StudioInitial; options: BuilderOptions; me: { email: string; first_name: string | null } }) {
  const token = useDashboardActionToken();
  const [flow, setFlow] = useState<Flow>(initial.draft);
  const [meta, setMeta] = useState({ status: initial.status, publishedVersion: initial.publishedVersion, published: initial.published, versions: initial.versions });
  const [settings, setSettings] = useState<AutomationSettings>({ enrollment: initial.enrollment, daily_cap: initial.daily_cap, description: initial.description });
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("visual");
  const [save, setSave] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState(() => new Date(initial.updated_at));
  const [notice, setNotice] = useState<string | null>(null);
  const [restore, setRestore] = useState<Flow | null>(null);
  const [panel, setPanel] = useState<null | "test" | "runs" | "versions" | "publish">(null);
  const [run, setRun] = useState<Run | null>(null);
  const rev = useRef(initial.draft_rev);
  const latest = useRef(flow);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const importRef = useRef<HTMLInputElement>(null);
  const libRef = usePanelRef();
  const cfgRef = usePanelRef();
  const [libOpen, setLibOpen] = useState(true);
  const [cfgOpen, setCfgOpen] = useState(true);
  // The starting layout depends on the screen, so the panel group mounts on the client:
  // side columns closed on small screens, otherwise as the person last left them.
  const [panes, setPanes] = useState<{ lib: boolean; cfg: boolean; narrow: boolean } | null>(null);
  useEffect(() => {
    let saved: { lib?: boolean; cfg?: boolean } = {};
    try { saved = JSON.parse(localStorage.getItem(PANES_KEY) ?? "{}"); } catch { /* storage unavailable */ }
    const narrow = window.innerWidth < 1024;
    const start = { lib: !narrow && saved.lib !== false, cfg: !narrow && saved.cfg !== false, narrow };
    setLibOpen(start.lib);
    setCfgOpen(start.cfg);
    setPanes(start);
  }, []);

  useEffect(() => {
    if (!panes || panes.narrow) return;
    try { localStorage.setItem(PANES_KEY, JSON.stringify({ lib: libOpen, cfg: cfgOpen })); } catch { /* storage unavailable */ }
  }, [panes, libOpen, cfgOpen]);

  const togglePane = (ref: typeof libRef) => {
    const p = ref.current;
    if (!p) return;
    if (p.isCollapsed()) p.expand(); else p.collapse();
  };

  const templates = useMemo(() => Object.fromEntries(options.templates.map((t) => [t.id, t.name])), [options.templates]);
  const { issues } = useMemo(() => validateFlow(flow), [flow]);
  const errors = issues.filter((i) => i.level === "error").length;
  const selectedNode = flow.nodes.find((n) => n.id === selected) ?? null;
  const changed = meta.published ? !sameFlow(meta.published, flow) : true;
  const path = useMemo(() => {
    if (!run) return null;
    const nodes = new Set(run.steps.map((s) => s.node_id));
    const edges = new Set(run.steps.flatMap((s, i) => (s.output && run.steps[i + 1] ? [`${s.node_id}:${s.output}`] : [])));
    return { nodes, edges };
  }, [run]);

  const api = useCallback(async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`/api/admin/automations/${initial.id}${path}`, {
      ...init, headers: { "Content-Type": "application/json", "x-mjg-action-token": token, ...(init.headers ?? {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409) return { conflict: true, ...body };
    if (!res.ok) throw new Error(body.error ?? "Something went wrong.");
    return body;
  }, [initial.id, token]);

  const refreshMeta = useCallback(async () => {
    const { automation } = await api("");
    setMeta({ status: automation.status, publishedVersion: automation.publishedVersion, published: automation.published, versions: automation.versions });
    return automation;
  }, [api]);

  // Unsaved work from an earlier visit, made on this same revision.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(backupKey(initial.id));
      const b = raw ? (JSON.parse(raw) as { rev: number; flow: unknown }) : null;
      const parsed = b && b.rev === initial.draft_rev ? flowSchema.safeParse(b.flow) : null;
      if (parsed?.success && !sameFlow(parsed.data, initial.draft)) setRestore(parsed.data);
      else if (raw) localStorage.removeItem(backupKey(initial.id));
    } catch { /* storage unavailable */ }
  }, [initial]);

  const change = useCallback((update: (f: Flow) => Flow) => {
    setFlow((f) => {
      const next = update(f);
      latest.current = next;
      try { localStorage.setItem(backupKey(initial.id), JSON.stringify({ rev: rev.current, flow: next })); } catch { /* storage unavailable */ }
      return next;
    });
    setSave((s) => (s === "conflict" ? s : "dirty"));
  }, [initial.id]);

  // Autosave a moment after the last change.
  useEffect(() => {
    if (save !== "dirty") return;
    const t = window.setTimeout(() => { queue.current = queue.current.then(async () => {
      setSave("saving");
      const sent = latest.current;
      try {
        const r = await api("", { method: "PUT", body: JSON.stringify({ draft: sent, rev: rev.current, actionToken: token }) });
        if (r.conflict) { setSave("conflict"); return; }
        rev.current = r.rev;
        setSavedAt(new Date());
        if (latest.current === sent) {
          try { localStorage.removeItem(backupKey(initial.id)); } catch { /* storage unavailable */ }
          setSave("saved");
        } else setSave("dirty");
      } catch {
        setSave("error");
      }
    }); }, 1200);
    return () => window.clearTimeout(t);
  }, [save, flow, initial.id, api, token]);

  useEffect(() => {
    if (save !== "error") return;
    const t = window.setTimeout(() => setSave("dirty"), 5000);
    return () => window.clearTimeout(t);
  }, [save]);

  // Automation settings (who can enter, daily limit, notes) save separately.
  const settingsTimer = useRef<number | null>(null);
  function changeSettings(patch: Partial<AutomationSettings>) {
    setSettings((s) => {
      const next = { ...s, ...patch };
      if (settingsTimer.current) window.clearTimeout(settingsTimer.current);
      settingsTimer.current = window.setTimeout(() => {
        void api("", { method: "PATCH", body: JSON.stringify({ ...next, actionToken: token }) }).catch((e) => setNotice(e.message));
      }, 800);
      return next;
    });
  }

  const addBlock = useCallback((type: BlockType, pos?: [number, number]) => {
    if (blockDef(type).trigger) {
      // One trigger per automation: a new trigger replaces the current one (keeping its link).
      change((f) => ({
        ...f,
        nodes: f.nodes.map((n) => (n.id === f.start ? { ...n, type, label: "", config: structuredClone(blockDef(type).defaults), next: n.next.next ? { next: n.next.next } : {} } : n)),
      }));
      setSelected(flow.start);
      setNotice(`Trigger changed to "${blockDef(type).label}".`);
      return;
    }
    const below = flow.nodes.find((n) => n.id === selected) ?? flow.nodes[flow.nodes.length - 1];
    const node = newNode(type, flow.nodes.map((n) => n.id), pos ?? [below.pos[0], below.pos[1] + 190]);
    change((f) => ({ ...f, nodes: [...f.nodes, node] }));
    setSelected(node.id);
    if (!pos) setFocus(node.id);
  }, [flow.nodes, flow.start, selected, change]);

  function exportJson() {
    const href = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href, download: `${flow.name.replace(/[^\w-]+/g, "-").toLowerCase() || "automation"}.json` });
    a.click();
    URL.revokeObjectURL(href);
  }

  async function importJson(file: File | null) {
    if (!file) return;
    try {
      const parsed = flowSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "That file isn't an MJG automation.");
      const data = parsed.data.nodes.every((n) => n.pos[0] === 0 && n.pos[1] === 0) ? layoutFlow(parsed.data) : parsed.data;
      change(() => data);
      setSelected(null);
      setNotice(`Imported "${data.name}" into the draft. Nothing is live until you publish.`);
    } catch (e) {
      setNotice(`Couldn't import that file: ${(e as Error).message}`);
    }
    if (importRef.current) importRef.current.value = "";
  }

  async function setStatus(status: "active" | "paused") {
    try {
      await api("", { method: "PATCH", body: JSON.stringify({ status, actionToken: token }) });
      await refreshMeta();
      setNotice(status === "paused" ? "Paused. Nobody new enters, and people inside wait until you resume." : "Resumed.");
    } catch (e) { setNotice((e as Error).message); }
  }

  async function archive() {
    if (!window.confirm("Archive this automation? It stops for good and everyone inside is taken out.")) return;
    try {
      await api("", { method: "DELETE", body: JSON.stringify({ actionToken: token }) });
      window.location.href = "/dashboard/automations";
    } catch (e) { setNotice((e as Error).message); }
  }

  const status = save === "saving" ? "Saving…" : save === "dirty" ? "Unsaved changes" : save === "error" ? "Couldn't save. Retrying…"
    : save === "conflict" ? "Someone else changed this automation" : `Saved · ${savedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;

  return (
    <div className="-mx-4 -mb-28 -mt-6 flex h-[calc(100dvh-65px)] flex-col border-t bg-background sm:-mx-6 lg:-mx-8 lg:-mb-6">
      <header className="flex items-center gap-2 border-b py-2 pl-2 pr-0 sm:pl-3">
        <Button asChild variant="ghost" size="icon" className="shrink-0"><Link href="/dashboard/automations" aria-label="All automations"><ArrowLeft className="h-4 w-4" /></Link></Button>
        <div className="min-w-[7rem] max-w-[22rem] shrink">
          <p className="truncate text-xs text-muted-foreground" title={meta.publishedVersion && changed ? "The draft has changes that aren't published yet" : undefined}>
            Automations · {meta.publishedVersion ? `Live: version ${meta.publishedVersion}${changed ? " · unpublished changes" : ""}` : "Not published yet"}
            {meta.status === "paused" ? " · Paused" : ""}
          </p>
          <p className="truncate font-semibold" title={flow.name}>{flow.name || "Untitled automation"}</p>
        </div>
        {/* One row always: when the actions don't fit, this strip scrolls sideways. */}
        <div className="sidebar-scroll flex min-w-0 flex-1 items-center overflow-x-auto py-0.5 pr-3"
          onWheel={(e) => { const el = e.currentTarget; if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY; }}>
        <span className={cn("shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs", save === "error" || save === "conflict" ? "border-destructive/40 text-destructive" : "text-muted-foreground")} aria-live="polite">{status}</span>
        <div className="ml-auto flex shrink-0 items-center gap-2 pl-2 [&>*]:shrink-0">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm">
                {issues.length ? <AlertTriangle className={cn("h-4 w-4", errors ? "text-destructive" : "text-amber-500")} /> : <CheckCircle2 className="h-4 w-4" />}
                {issues.length ? `${issues.length} ${issues.length === 1 ? "issue" : "issues"}` : "No issues"}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80">
              {issues.length ? <div className="max-h-80 overflow-y-auto"><IssueList issues={issues} onSelect={setSelected} /></div> : <p className="text-sm text-muted-foreground">No problems found.</p>}
            </PopoverContent>
          </Popover>
          <Button variant="outline" size="sm" onClick={() => setPanel("test")}><FlaskConical className="h-4 w-4" /> Test</Button>
          <Button variant="outline" size="sm" onClick={() => setPanel("runs")}><Users className="h-4 w-4" /> People</Button>
          <Button variant="outline" size="sm" onClick={() => setPanel("versions")}><History className="h-4 w-4" /> Versions</Button>
          {meta.publishedVersion ? (
            meta.status === "paused"
              ? <Button variant="outline" size="sm" onClick={() => void setStatus("active")}><Play className="h-4 w-4" /> Resume</Button>
              : <Button variant="outline" size="sm" onClick={() => void setStatus("paused")}><Pause className="h-4 w-4" /> Pause</Button>
          ) : null}
          <input ref={importRef} type="file" accept="application/json,.json" hidden onChange={(e) => void importJson(e.target.files?.[0] ?? null)} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => change((f) => layoutFlow(f))}><Workflow className="h-4 w-4" /> Tidy up layout</DropdownMenuItem>
              <DropdownMenuItem onClick={() => importRef.current?.click()}><Upload className="h-4 w-4" /> Import JSON</DropdownMenuItem>
              <DropdownMenuItem onClick={exportJson}><Download className="h-4 w-4" /> Export JSON</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void archive()} className="text-destructive"><Archive className="h-4 w-4" /> Archive</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" className="bg-[#1f1a14] text-[#f3e6cf] hover:bg-[#1f1a14]/90 dark:bg-[#f3e6cf] dark:text-[#1f1a14] dark:hover:bg-[#f3e6cf]/90" onClick={() => setPanel("publish")}><Rocket className="h-4 w-4" /> Publish</Button>
        </div>
        </div>
      </header>

      {(restore || notice || save === "conflict" || run) && (
        <div className="flex flex-wrap items-center gap-3 border-b bg-muted/50 px-4 py-2 text-sm">
          {save === "conflict" ? (
            <><span>Someone else saved this automation while you were editing (maybe Claude or ChatGPT). Reload to see their version; your changes stay in this browser until you do.</span>
              <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload</Button></>
          ) : restore ? (
            <><span>You have unsaved changes from an earlier visit.</span>
              <Button size="sm" onClick={() => { change(() => restore); setRestore(null); }}>Restore them</Button>
              <Button size="sm" variant="ghost" onClick={() => { try { localStorage.removeItem(backupKey(initial.id)); } catch { /* storage unavailable */ } setRestore(null); }}>Discard</Button></>
          ) : run ? (
            <><span>Showing the path {run.is_test ? "of a test run" : `${run.subject.first_name || run.subject.email || "someone"} took`}.</span>
              <Button size="sm" variant="ghost" onClick={() => setRun(null)}>Clear</Button></>
          ) : (
            <><span>{notice}</span><Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button></>
          )}
        </div>
      )}

      {!panes ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading canvas…</div>
      ) : (
      <ResizablePanelGroup className="min-h-0 flex-1">
        <ResizablePanel id="library" panelRef={libRef} defaultSize={panes.lib ? 240 : 0} minSize={180} maxSize={420} collapsible collapsedSize={0}
          onResize={(s) => setLibOpen(s.inPixels > 0)} className="min-h-0">
          <aside className="h-full min-h-0" aria-label="Block library"><BlockLibrary onAdd={(t) => addBlock(t)} /></aside>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="canvas" minSize={panes.narrow ? 120 : 300} className="relative min-h-0">
          <div className="absolute left-3 top-3 z-10 flex items-center gap-2">
            <Button variant="outline" size="icon" className="h-8 w-8 bg-background shadow-sm" onClick={() => togglePane(libRef)}
              aria-label={libOpen ? "Hide block library" : "Show block library"} title={libOpen ? "Hide block library" : "Show block library"}>
              {libOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
            </Button>
            <div className="flex gap-1 rounded-lg border bg-background p-1 shadow-sm" role="tablist" aria-label="Editor">
              {([["visual", "Visual builder", Workflow], ["json", "JSON", Braces]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={cn("flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium", tab === id ? "bg-muted" : "text-muted-foreground hover:text-foreground")}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>
          </div>
          <Button variant="outline" size="icon" className="absolute right-3 top-3 z-10 h-8 w-8 bg-background shadow-sm" onClick={() => togglePane(cfgRef)}
            aria-label={cfgOpen ? "Hide settings panel" : "Show settings panel"} title={cfgOpen ? "Hide settings panel" : "Show settings panel"}>
            {cfgOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </Button>
          {tab === "visual" ? (
            <ReactFlowProvider>
              <FlowCanvas flow={flow} issues={issues} selected={selected} focus={focus} path={path} templates={templates}
                onSelect={setSelected} onChange={change} onDropBlock={(t, p) => addBlock(t, p)} />
            </ReactFlowProvider>
          ) : (
            <JsonEditor key={JSON.stringify(flow).length} flow={flow} onApply={(f) => { change(() => f); setTab("visual"); }} />
          )}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="config" panelRef={cfgRef} defaultSize={panes.cfg ? 320 : 0} minSize={260} maxSize={560} collapsible collapsedSize={0}
          onResize={(s) => setCfgOpen(s.inPixels > 0)} className="min-h-0">
          <aside className="sidebar-scroll h-full min-h-0 overflow-y-auto" aria-label="Settings">
            <ConfigPanel flow={flow} selected={selectedNode} issues={issues} options={options} settings={settings} onChange={change} onSelect={setSelected} onSettings={changeSettings} />
          </aside>
        </ResizablePanel>
      </ResizablePanelGroup>
      )}

      <TestDialog open={panel === "test"} onOpenChange={(o) => setPanel(o ? "test" : null)} me={me} staff={options.staff} saved={save === "saved"} api={api} token={token} flow={flow}
        onShowPath={(r) => { setRun(r); setPanel(null); }} />
      <RunsSheet open={panel === "runs"} onOpenChange={(o) => setPanel(o ? "runs" : null)} api={api} token={token} flow={flow}
        me={me} staff={options.staff} live={Boolean(meta.publishedVersion) && meta.status === "active"}
        onShowPath={(r) => { setRun(r); setPanel(null); }} />
      <VersionsSheet open={panel === "versions"} onOpenChange={(o) => setPanel(o ? "versions" : null)} versions={meta.versions} live={meta.publishedVersion}
        onRollback={async (versionId) => {
          await api("/rollback", { method: "POST", body: JSON.stringify({ versionId, actionToken: token }) });
          const a = await refreshMeta();
          rev.current = a.draft_rev;
          setFlow(a.draft);
          latest.current = a.draft;
          setSave("saved");
          setNotice("Rolled back. New people follow that version; people already inside keep theirs.");
        }} />
      <PublishDialog open={panel === "publish"} onOpenChange={(o) => setPanel(o ? "publish" : null)} api={api} token={token} saved={save === "saved"} errors={errors}
        onPublished={async (v) => { await refreshMeta(); setNotice(`Published version ${v}. It's live.`); }} />
    </div>
  );
}

function JsonEditor({ flow, onApply }: { flow: Flow; onApply: (f: Flow) => void }) {
  const [text, setText] = useState(() => JSON.stringify(flow, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex h-full flex-col gap-3 bg-muted/40 p-4 pt-16">
      <Textarea spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} className="min-h-0 flex-1 resize-none bg-background font-mono text-xs" aria-label="Automation JSON" />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={() => {
          try {
            const parsed = flowSchema.safeParse(JSON.parse(text));
            if (!parsed.success) throw new Error(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
            setError(null);
            onApply(parsed.data.nodes.every((n) => n.pos[0] === 0 && n.pos[1] === 0) ? layoutFlow(parsed.data) : parsed.data);
          } catch (e) { setError((e as Error).message); }
        }}>Apply JSON</Button>
        <span className="text-xs text-muted-foreground">Paste an automation from Claude or ChatGPT here, or ask them to build it directly with the MJG connector.</span>
        {error && <p className="w-full text-xs text-destructive">{error}</p>}
      </div>
    </div>
  );
}

function StepList({ run, flow }: { run: Run; flow: Flow }) {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  return (
    <ol className="space-y-1">
      {run.steps.map((s) => {
        const n = byId.get(s.node_id);
        const name = n ? n.label || blockDef(n.type).label : s.node_id;
        const out = n && s.output ? outLabel(n, s.output) : s.output;
        const detail = s.data?.reason || s.data?.error || (s.data?.until ? `until ${fmt(s.data.until)}` : "") || (s.data?.would_wait_until ? `(test: would wait until ${fmt(s.data.would_wait_until)})` : "") || (s.data?.not_sent ? `(test: not sent) “${s.data.text}”` : "") || (s.data?.not_applied ? "(test: not applied)" : "") || (s.data?.to ? `to ${s.data.to}` : "");
        return (
          <li key={s.seq} className="text-xs">
            <span className="font-medium">{name}</span> → <span className={cn(s.output === "failed" || s.output === "error" ? "text-destructive" : s.output === "skipped" || s.output === "blocked" || s.output === "held" ? "text-amber-600" : "")}>{out ?? "…"}</span>
            {detail ? <span className="text-muted-foreground"> · {String(detail)}</span> : null}
            {s.data?.message_id && !run.is_test ? <TrackingChips t={s.tracking} /> : null}
            {s.tracking?.links.length ? <span className="block truncate pl-3 text-[11px] text-muted-foreground">Clicked: {s.tracking.links.join(", ")}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

type Staff = BuilderOptions["staff"];

/** Staff list with the signed-in person first, labelled "Me". */
function staffOptions(me: { email: string; first_name: string | null }, staff: Staff) {
  const mine = me.email.toLowerCase();
  const rest = staff.filter((s) => s.email !== mine);
  return [
    { value: mine, label: `Me (${me.email})` },
    ...rest.map((s) => ({ value: s.email, label: `${s.name || s.email} (${s.email})` })),
  ];
}

function TestDialog({ open, onOpenChange, me, staff, saved, api, token, flow, onShowPath }: {
  open: boolean; onOpenChange: (o: boolean) => void; me: { email: string; first_name: string | null }; staff: Staff; saved: boolean;
  api: (p: string, i?: RequestInit) => Promise<any>; token: string; flow: Flow; onShowPath: (r: Run) => void;
}) {
  const [to, setTo] = useState(me.email.toLowerCase());
  const people = useMemo(() => staffOptions(me, staff), [me, staff]);
  const [firstName, setFirstName] = useState(me.first_name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Run | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Test this automation</DialogTitle>
          <DialogDescription>
            Plays the current draft once, right now. Emails go to the address below with a [Test] subject. Waits are skipped, and texts and tags are shown here instead of being applied.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 text-sm font-medium">Send to (staff only)
            <Choice ariaLabel="Send test to" value={to} options={people} onChange={(v) => {
              setTo(v);
              const s = v === me.email.toLowerCase() ? { first_name: me.first_name } : staff.find((x) => x.email === v);
              if (s?.first_name) setFirstName(s.first_name);
            }} />
          </div>
          <label className="space-y-1.5 text-sm font-medium">First name to use<Input value={firstName} onChange={(e) => setFirstName(e.target.value)} /></label>
        </div>
        {!saved ? <p className="text-xs text-amber-600">Waiting for your latest changes to save…</p> : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {result ? (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3">
            <p className="text-sm font-medium">Result: {result.status}</p>
            <StepList run={result} flow={flow} />
            <Button size="sm" variant="outline" onClick={() => onShowPath(result)}>Show on canvas</Button>
          </div>
        ) : null}
        <DialogFooter>
          <Button disabled={busy || !saved || !to} onClick={async () => {
            setBusy(true); setError(null); setResult(null);
            try { setResult((await api("/test", { method: "POST", body: JSON.stringify({ to, firstName, actionToken: token }) })).run); }
            catch (e) { setError((e as Error).message); }
            finally { setBusy(false); }
          }}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />} Run test</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const OTHER = "__other__";

function AddPerson({ me, staff, live, api, token, onAdded }: {
  me: { email: string; first_name: string | null }; staff: Staff; live: boolean;
  api: (p: string, i?: RequestInit) => Promise<any>; token: string; onAdded: () => Promise<void>;
}) {
  const people = useMemo(() => [...staffOptions(me, staff), { value: OTHER, label: "Someone else…" }], [me, staff]);
  const [pick, setPick] = useState(me.email.toLowerCase());
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState(me.first_name ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const to = pick === OTHER ? email.trim() : pick;
  return (
    <div className="space-y-2 rounded-lg border bg-muted/40 p-3">
      <p className="text-sm font-medium">Add a person</p>
      <p className="text-xs text-muted-foreground">
        {live ? "They start at the top of the live version, the same as someone the trigger found. Emails are real (no [Test] subject) and waits are real." : "Publish this automation (and make sure it isn't paused) to add people by hand. Use Test to try it on yourself first."}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Choice ariaLabel="Person to add" value={pick} options={people} disabled={!live} onChange={(v) => {
          setPick(v); setMsg(null);
          const s = v === me.email.toLowerCase() ? { first_name: me.first_name } : staff.find((x) => x.email === v);
          setFirstName(s?.first_name ?? "");
        }} />
        <Input aria-label="First name" placeholder="First name" value={firstName} disabled={!live} onChange={(e) => setFirstName(e.target.value)} />
        {pick === OTHER ? <Input className="sm:col-span-2" type="email" aria-label="Email" placeholder="name@example.com" value={email} disabled={!live} onChange={(e) => setEmail(e.target.value)} /> : null}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!live || busy || !/^\S+@\S+\.\S+$/.test(to)} onClick={async () => {
          if (!window.confirm(`Add ${to} to this live automation? They will get the real emails and texts.`)) return;
          setBusy(true); setMsg(null);
          try {
            await api("/enroll", { method: "POST", body: JSON.stringify({ email: to, first_name: firstName.trim() || undefined, actionToken: token }) });
            setMsg({ ok: true, text: `Added ${to}.` });
            await onAdded();
          } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
          finally { setBusy(false); }
        }}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />} Add</Button>
        {msg ? <span className={cn("text-xs", msg.ok ? "text-muted-foreground" : "text-destructive")}>{msg.text}</span> : null}
      </div>
    </div>
  );
}

function RunsSheet({ open, onOpenChange, api, token, flow, me, staff, live, onShowPath }: {
  open: boolean; onOpenChange: (o: boolean) => void; api: (p: string, i?: RequestInit) => Promise<any>; token: string; flow: Flow;
  me: { email: string; first_name: string | null }; staff: Staff; live: boolean; onShowPath: (r: Run) => void;
}) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [tests, setTests] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try { setRuns((await api(`/runs${tests ? "?tests=1" : ""}`)).runs); } catch (e) { setError((e as Error).message); }
  }, [api, tests]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <SheetTitle className="flex items-center gap-2"><Users className="h-4 w-4" /> People in this automation</SheetTitle>
          <SheetDescription>Everyone who entered, newest first, and every step they took.</SheetDescription>
          <label className="flex items-center gap-2 text-xs"><Checkbox checked={tests} onCheckedChange={(v) => setTests(v === true)} /> Include test runs</label>
        </SheetHeader>
        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          <AddPerson me={me} staff={staff} live={live} api={api} token={token} onAdded={load} />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {runs === null ? <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p> : null}
          {runs?.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">Nobody has entered yet.</p> : null}
          {runs?.map((r) => (
            <div key={r.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-medium">{[r.subject.first_name, r.subject.last_name].filter(Boolean).join(" ") || r.subject.email || "Unknown"}</span>
                {r.is_test ? <span className="rounded bg-muted px-1.5 text-[10px]">Test</span> : null}
                <span className="ml-auto text-xs text-muted-foreground">{fmt(r.started_at)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {r.subject.email ?? ""} · <span className={cn(r.status === "failed" && "text-destructive")}>{r.status}{r.status === "waiting" && r.resume_at ? ` until ${fmt(r.resume_at)}` : ""}</span>
                {r.error ? ` · ${r.error}` : ""}
              </p>
              <StepList run={r} flow={flow} />
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" className="h-7" onClick={() => onShowPath(r)}>Show on canvas</Button>
                {(r.status === "waiting" || r.status === "running") && !r.is_test ? (
                  <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={async () => {
                    if (!window.confirm("Take this person out of the automation?")) return;
                    await api("/runs", { method: "POST", body: JSON.stringify({ runId: r.id, actionToken: token }) });
                    await load();
                  }}>Take out</Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function VersionsSheet({ open, onOpenChange, versions, live, onRollback }: {
  open: boolean; onOpenChange: (o: boolean) => void; versions: StudioInitial["versions"]; live: number | null; onRollback: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <SheetTitle className="flex items-center gap-2"><History className="h-4 w-4" /> Published versions</SheetTitle>
          <SheetDescription>Every publish is kept. Rolling back makes that version live and copies it into the draft.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {!versions.length ? <p className="p-6 text-center text-sm text-muted-foreground">Not published yet.</p> : null}
          {versions.map((v) => (
            <div key={v.id} className={cn("rounded-lg border p-3", v.version === live && "border-[#b88a4a]")}>
              <div className="flex items-center gap-2">
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold">v{v.version}</span>
                {v.version === live ? <span className="rounded bg-[#b88a4a]/15 px-1.5 py-0.5 text-xs font-medium text-[#8a6430]">Live</span> : null}
                <span className="ml-auto text-xs text-muted-foreground">{fmt(v.created_at)}</span>
              </div>
              {v.note ? <p className="mt-1 text-sm">{v.note}</p> : null}
              {v.version !== live ? (
                <Button size="sm" variant="outline" className="mt-2 h-7" disabled={busy === v.id} onClick={async () => {
                  if (!window.confirm(`Make version ${v.version} live again?`)) return;
                  setBusy(v.id); setError(null);
                  try { await onRollback(v.id); onOpenChange(false); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
                }}>Roll back to this version</Button>
              ) : null}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function PublishDialog({ open, onOpenChange, api, token, saved, errors, onPublished }: {
  open: boolean; onOpenChange: (o: boolean) => void; api: (p: string, i?: RequestInit) => Promise<any>; token: string; saved: boolean; errors: number;
  onPublished: (version: number) => Promise<void>;
}) {
  const [days, setDays] = useState(0);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !saved) return;
    setPreview(null); setError(null);
    api(`/publish?backfillDays=${days}`).then((r) => setPreview(r.preview)).catch((e) => setError(e.message));
  }, [open, saved, days, api]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publish{preview ? ` version ${preview.next_version}` : ""}</DialogTitle>
          <DialogDescription>Publishing makes this draft live. Real people will receive these emails and texts.</DialogDescription>
        </DialogHeader>
        {errors ? <p className="text-sm text-destructive">Fix the {errors} error{errors === 1 ? "" : "s"} in Checks first.</p> : null}
        {!saved ? <p className="text-xs text-amber-600">Waiting for your latest changes to save…</p> : null}
        {preview ? (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
            <p><span className="text-muted-foreground">Trigger:</span> {preview.trigger ?? "none"}</p>
            <p><span className="text-muted-foreground">Blocks:</span> {preview.blocks}</p>
            <p>{preview.note}</p>
            {preview.warnings?.length ? <p className="text-xs text-amber-600">{preview.warnings.length} warning{preview.warnings.length === 1 ? "" : "s"} (not blocking).</p> : null}
          </div>
        ) : null}
        <div className="space-y-1.5 text-sm font-medium">
          <span>Who enters</span>
          <Choice ariaLabel="Who enters" value={String(days)} onChange={(v) => setDays(Number(v))} options={[
            { value: "0", label: "Only people who trigger it from now on" },
            { value: "1", label: "Also people from the last 24 hours" },
            { value: "7", label: "Also people from the last 7 days" },
            { value: "30", label: "Also people from the last 30 days" },
          ]} />
        </div>
        <label className="space-y-1.5 text-sm font-medium">Note (optional)<Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed" /></label>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button disabled={busy || !saved || errors > 0} className="bg-[#1f1a14] text-[#f3e6cf] hover:bg-[#1f1a14]/90 dark:bg-[#f3e6cf] dark:text-[#1f1a14] dark:hover:bg-[#f3e6cf]/90" onClick={async () => {
            setBusy(true); setError(null);
            try {
              const r = await api("/publish", { method: "POST", body: JSON.stringify({ note, backfillDays: days, actionToken: token }) });
              await onPublished(r.version);
              onOpenChange(false);
            } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
          }}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />} Publish</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
