"use client";

// Version history for one email template. Every save (dashboard, Claude, ChatGPT,
// Shepherd, restore) is kept. "Load into editor" puts an old version into the form
// unsaved, so it is reviewed and then saved like any other edit.

import { useCallback, useEffect, useState } from "react";
import { Bot, Eye, History, Loader2, Undo2, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { describeVersion, sourceLabel } from "@/lib/email/template-versions-core";

export type TemplateVersionContent = {
  id: string;
  version_number: number;
  name: string | null;
  subject: string | null;
  preheader: string | null;
  html_body: string | null;
  text_body: string | null;
  category: string | null;
  status: string | null;
};

type VersionMeta = {
  id: string;
  version_number: number;
  subject: string | null;
  status: string | null;
  changed_fields: string[];
  source: string;
  note: string | null;
  actor_name: string | null;
  created_at: string;
};

const AI_SOURCES = new Set(["claude", "chatgpt", "shepherd", "ai connector", "agent"]);

function formatWhen(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function useTemplateVersions(templateId: string | undefined) {
  const actionToken = useDashboardActionToken();
  const [versions, setVersions] = useState<VersionMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!templateId) {
      setVersions([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/email/templates/${templateId}/versions`, { headers: { "x-mjg-action-token": actionToken } });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error ?? "Could not load versions.");
      setVersions(payload.versions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load versions.");
    } finally {
      setLoading(false);
    }
  }, [templateId, actionToken]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { versions, loading, error, refresh };
}

export function TemplateVersionHistory({
  templateId,
  open,
  onOpenChange,
  versions,
  loading,
  error,
  renderPreview,
  onLoad,
}: {
  templateId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versions: VersionMeta[];
  loading: boolean;
  error: string | null;
  /** Wraps a version's HTML for the preview iframe (merge fields filled with samples). */
  renderPreview: (html: string) => string;
  onLoad: (version: TemplateVersionContent) => void;
}) {
  const actionToken = useDashboardActionToken();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<TemplateVersionContent | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function fetchVersion(id: string): Promise<TemplateVersionContent | null> {
    setBusyId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/email/templates/${templateId}/versions/${id}`, { headers: { "x-mjg-action-token": actionToken } });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error ?? "Could not load that version.");
      return payload.version as TemplateVersionContent;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not load that version.");
      return null;
    } finally {
      setBusyId(null);
    }
  }

  const current = versions[0]?.version_number;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
          <SheetHeader className="border-b px-5 py-4 text-left">
            <SheetTitle className="flex items-center gap-2"><History className="h-4 w-4" /> Version history</SheetTitle>
            <SheetDescription>
              Every save is kept, whether it came from the dashboard, Claude, ChatGPT or Shepherd. Loading an old version puts it in the
              editor; nothing changes until you save.
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto p-3">
            {loading && !versions.length ? <p className="flex items-center gap-2 px-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p> : null}
            {error ? <p className="px-2 py-2 text-sm text-destructive">{error}</p> : null}
            {actionError ? <p className="px-2 py-2 text-sm text-destructive">{actionError}</p> : null}
            {!loading && !error && !versions.length ? <p className="px-2 py-8 text-center text-sm text-muted-foreground">No versions yet. One is saved every time this template is saved.</p> : null}
            <ul className="space-y-2">
              {versions.map((v) => {
                const isAi = AI_SOURCES.has(v.source.toLowerCase());
                const isCurrent = v.version_number === current;
                return (
                  <li key={v.id} className={`rounded-lg border p-3 ${isCurrent ? "border-[#b88a4a]" : "border-border"}`}>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold">v{v.version_number}</span>
                      {isCurrent ? <span className="rounded bg-[#b88a4a]/15 px-1.5 py-0.5 text-xs font-medium text-[#8a6430]">Current</span> : null}
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {isAi ? <Bot className="h-3 w-3" /> : <User className="h-3 w-3" />}
                        {sourceLabel(v.source)}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">{formatWhen(v.created_at)}</span>
                    </div>
                    <p className="mt-1.5 text-sm">{describeVersion(v)}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {v.actor_name ? `${v.actor_name} · ` : ""}{v.subject ?? ""}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <Button
                        type="button" size="sm" variant="ghost" className="h-7" disabled={busyId === v.id}
                        onClick={async () => { const full = await fetchVersion(v.id); if (full) setPreview(full); }}
                      >
                        <Eye className="h-3.5 w-3.5" /> Preview
                      </Button>
                      {!isCurrent ? (
                        <Button
                          type="button" size="sm" variant="outline" className="h-7" disabled={busyId === v.id}
                          onClick={async () => { const full = await fetchVersion(v.id); if (full) { onLoad(full); onOpenChange(false); } }}
                        >
                          {busyId === v.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />} Load into editor
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </SheetContent>
      </Sheet>

      {preview ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Version preview">
          <div className="flex h-[92vh] w-full max-w-[92rem] flex-col overflow-hidden rounded-md border bg-background shadow-xl">
            <div className="flex items-center gap-3 border-b px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold">Version {preview.version_number}</p>
                <p className="truncate text-xs text-muted-foreground">{preview.subject}</p>
              </div>
              {preview.version_number !== current ? (
                <Button className="ml-auto" type="button" size="sm" variant="outline" onClick={() => { onLoad(preview); setPreview(null); onOpenChange(false); }}>
                  <Undo2 className="h-3.5 w-3.5" /> Load into editor
                </Button>
              ) : null}
              <Button className={preview.version_number === current ? "ml-auto" : ""} size="icon" type="button" variant="ghost" onClick={() => setPreview(null)} aria-label="Close preview">
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-auto bg-muted p-2 sm:p-3">
              <div className="mx-auto w-full max-w-[86rem] overflow-hidden rounded-md border bg-white shadow-sm">
                <iframe className="h-[80vh] w-full bg-white" sandbox="" srcDoc={renderPreview(preview.html_body ?? "")} title={`Version ${preview.version_number} preview`} />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
