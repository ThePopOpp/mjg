"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Upload, Workflow } from "lucide-react";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AutomationSummary } from "@/lib/automations/server";
import { cn } from "@/lib/utils";

const STATUS: Record<string, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-muted text-muted-foreground" },
  active: { label: "On", className: "bg-[#b88a4a]/15 text-[#8a6430]" },
  paused: { label: "Paused", className: "bg-amber-500/15 text-amber-700" },
};

export function AutomationsList({ initial }: { initial: AutomationSummary[] }) {
  const router = useRouter();
  const token = useDashboardActionToken();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"create" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function create(body: Record<string, unknown>, kind: "create" | "import") {
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch("/api/admin/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-mjg-action-token": token },
        body: JSON.stringify({ ...body, actionToken: token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn't create the automation.");
      router.push(`/dashboard/automations/${data.automation.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  async function importFile(file: File | null) {
    if (!file) return;
    try {
      await create({ definition: JSON.parse(await file.text()) }, "import");
    } catch {
      setError("That file isn't valid JSON.");
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => { e.preventDefault(); void create({ name }, "create"); }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Check-In follow-up" className="max-w-xs" aria-label="New automation name" />
        <Button type="submit" disabled={busy !== null}>
          {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} New automation
        </Button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void importFile(e.target.files?.[0] ?? null)} />
        <Button type="button" variant="outline" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
          {busy === "import" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Import JSON
        </Button>
      </form>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {initial.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <Workflow className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 font-medium">No automations yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Start one above, import a JSON file, or ask Claude or ChatGPT to build one with the MJG connector. Nothing runs until you publish it.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Automation</th>
                <th className="px-4 py-2.5 font-medium">Trigger</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Live version</th>
                <th className="px-4 py-2.5 text-right font-medium">People inside</th>
                <th className="px-4 py-2.5 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {initial.map((a) => {
                const s = STATUS[a.status] ?? STATUS.draft;
                return (
                  <tr key={a.id} className="hover:bg-muted/30">
                    <td className="px-4 py-3">
                      <Link href={`/dashboard/automations/${a.id}`} className="font-medium hover:underline">{a.name}</Link>
                      {a.description ? <p className="line-clamp-1 text-xs text-muted-foreground">{a.description}</p> : null}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{a.trigger_label ?? "—"}</td>
                    <td className="px-4 py-3"><span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", s.className)}>{s.label}</span></td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {a.published_version ? `v${a.published_version}` : "Not published"}
                      {a.published_version && a.draft_changed ? <span className="ml-1 text-xs">(draft changed)</span> : null}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{a.active_people}</td>
                    <td className="px-4 py-3 text-muted-foreground">{new Date(a.updated_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
