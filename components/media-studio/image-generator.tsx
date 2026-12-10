"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, ExternalLink, Loader2, Settings2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Settings = { hasKey: boolean; keySource: "dashboard" | "env" | null; keyLast4: string | null; model: string; dailyCap: number; monthlyBudgetUsd: number | null; brandPreambleEnabled: boolean };
type Recent = { id: string; kind: string; prompt: string | null; status: string; error: string | null; image_size: string | null; est_cost_usd: number | null; created_at: string; via: string; media_asset_id: string | null; media_assets: { file_url: string; title: string } | null };
type Photo = { id: string; title: string; file_url: string | null };
type Result = { mediaId: string; url: string; title: string; estCostUsd: number; note?: string };

const PRESETS: Array<{ label: string; ratio: string }> = [
  { label: "Article header", ratio: "16:9" },
  { label: "Email banner", ratio: "21:9" },
  { label: "Square", ratio: "1:1" },
  { label: "Social portrait", ratio: "4:5" },
  { label: "Story", ratio: "9:16" },
];
const PRICE: Record<string, number> = { "1K": 0.0336, "2K": 0.0504, "4K": 0.113, "8K": 0.3402 };
type Mode = "generate" | "edit" | "remove_background" | "upscale";

export function ImageGenerator({ actionToken, photos }: { actionToken: string; photos: Photo[] }) {
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [usage, setUsage] = useState<{ last24h: number; monthSpendUsd: number } | null>(null);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [mode, setMode] = useState<Mode>("generate");
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("16:9");
  const [size, setSize] = useState("1K");
  const [transparent, setTransparent] = useState(false);
  const [brand, setBrand] = useState(true);
  const [sourceId, setSourceId] = useState("");
  const [refIds, setRefIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const call = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      const res = await fetch("/api/admin/media/images", {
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

  const refresh = useCallback(async () => {
    const json = await call("state");
    setSettings(json.settings);
    setUsage(json.usage);
    setRecent(json.recent);
    setCanManage(json.canManage);
    setBrand(json.settings.brandPreambleEnabled);
  }, [call]);

  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, [refresh]);

  const effectiveSize = mode === "upscale" ? (size === "8K" ? "8K" : "4K") : size;

  const generate = async () => {
    setBusy("generate");
    setError(null);
    setResult(null);
    try {
      if (["4K", "8K"].includes(effectiveSize) && !window.confirm(`This ${effectiveSize} image costs about $${PRICE[effectiveSize].toFixed(2)}. Continue?`)) return;
      const json = await call("generate", {
        kind: mode, prompt, title, imageSize: effectiveSize, aspectRatio: mode === "generate" || mode === "edit" ? ratio : null,
        background: transparent ? "transparent" : "auto", useBrandStyle: brand, sourceMediaId: mode === "generate" ? null : sourceId,
        referenceMediaIds: mode === "generate" ? refIds : [],
      });
      setResult(json);
      await refresh();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const needsSource = mode !== "generate";
  const canRun = !busy && settings?.hasKey && (needsSource ? Boolean(sourceId) : true) && (mode === "generate" || mode === "edit" ? prompt.trim().length > 2 : true);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-[#b88a4a]" />Generate image</CardTitle>
          <CardDescription>
            Google Nano Banana 3. Images save to Photo Files. Michael, his family, real people and the book cover are never generated: use real photos.
            {usage && settings ? ` Today: ${usage.last24h}/${settings.dailyCap} · this month ≈ $${usage.monthSpendUsd.toFixed(2)}${settings.monthlyBudgetUsd !== null ? ` of $${settings.monthlyBudgetUsd}` : ""}.` : ""}
          </CardDescription>
        </div>
        {canManage ? (
          <Button variant="outline" size="sm" onClick={() => setShowSettings((v) => !v)}><Settings2 className="mr-2 h-4 w-4" />Settings</Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-5">
        {settings && !settings.hasKey ? (
          <div className="rounded-md border border-[#b88a4a]/50 bg-[#b88a4a]/10 p-3 text-sm">
            No Gemini API key yet. {canManage ? "Open Settings and paste a key from Google AI Studio (a paid-tier project; Nano Banana 3 has no free tier)." : "Ask a Super Admin to add one."}
          </div>
        ) : null}

        {showSettings && settings ? <SettingsPanel settings={settings} call={call} onSaved={refresh} /> : null}

        <div className="flex flex-wrap gap-1 rounded-lg border bg-muted p-1 text-sm">
          {([["generate", "New image"], ["edit", "Edit an image"], ["remove_background", "Remove background"], ["upscale", "Upscale"]] as Array<[Mode, string]>).map(([m, label]) => (
            <button key={m} type="button" onClick={() => setMode(m)} className={cn("rounded-md px-3 py-1.5 font-medium", mode === m ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>{label}</button>
          ))}
        </div>

        {needsSource ? (
          <div className="space-y-1.5">
            <Label>Library image</Label>
            <PhotoPicker photos={photos} value={sourceId ? [sourceId] : []} onChange={(ids) => setSourceId(ids[ids.length - 1] ?? "")} single />
          </div>
        ) : null}

        {mode === "generate" || mode === "edit" ? (
          <div className="space-y-1.5">
            <Label>{mode === "edit" ? "What to change" : "Describe the image"}</Label>
            <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} placeholder={mode === "edit" ? "Make it early-morning light and remove the coffee cup." : "A weathered wooden desk by a window at sunrise, an open journal and a pen, soft warm light, quiet and hopeful."} />
          </div>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          {mode === "generate" || mode === "edit" ? (
            <div className="space-y-1.5">
              <Label>Shape</Label>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <button key={p.ratio} type="button" onClick={() => setRatio(p.ratio)} className={cn("rounded-md border px-2.5 py-1 text-xs", ratio === p.ratio ? "border-[#b88a4a] bg-[#b88a4a]/15 text-[#6f4f22]" : "text-muted-foreground")}>
                    {p.label} <span className="opacity-70">{p.ratio}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>Size</Label>
            <div className="flex gap-1.5">
              {(mode === "upscale" ? ["4K", "8K"] : ["1K", "2K", "4K"]).map((s) => (
                <button key={s} type="button" onClick={() => setSize(s)} className={cn("rounded-md border px-2.5 py-1 text-xs", effectiveSize === s ? "border-[#b88a4a] bg-[#b88a4a]/15 text-[#6f4f22]" : "text-muted-foreground")}>
                  {s} <span className="opacity-70">${PRICE[s].toFixed(2)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === "generate" ? (
          <>
            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={brand} onChange={(e) => setBrand(e.target.checked)} />MJG house style</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />Transparent background</label>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">Reference images ({refIds.length}) — for a consistent look</summary>
              <div className="mt-2"><PhotoPicker photos={photos} value={refIds} onChange={(ids) => setRefIds(ids.slice(0, 6))} /></div>
            </details>
          </>
        ) : null}

        <div className="space-y-1.5"><Label>Title in the library (optional)</Label><Input value={title} onChange={(e) => setTitle(e.target.value)} /></div>

        <div className="flex items-center gap-3">
          <Button onClick={generate} disabled={!canRun}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}{busy ? "Working… (up to a minute)" : mode === "generate" ? "Generate" : mode === "edit" ? "Apply edit" : mode === "upscale" ? "Upscale" : "Remove background"}</Button>
          <span className="text-xs text-muted-foreground">≈ ${PRICE[effectiveSize].toFixed(2)}</span>
        </div>

        {error ? (
          <div className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            <span>{error}</span><button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X className="h-4 w-4" /></button>
          </div>
        ) : null}

        {result ? (
          <div className="space-y-2 rounded-md border p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={result.url} alt={result.title} className="max-h-[420px] w-full rounded-md bg-[repeating-conic-gradient(#eee_0_25%,#fff_0_50%)] bg-[length:16px_16px] object-contain" />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{result.title}</span>
              <span className="text-muted-foreground">· ≈ ${result.estCostUsd.toFixed(2)} · saved to Photo Files</span>
              <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(result.url)}><Copy className="mr-2 h-3.5 w-3.5" />Copy URL</Button>
              <a href={result.url} target="_blank" rel="noreferrer" className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground"><ExternalLink className="mr-1 h-3.5 w-3.5" />Open</a>
              <Button variant="ghost" size="sm" onClick={() => { setMode("edit"); setSourceId(result.mediaId); setPrompt(""); }}>Edit this</Button>
            </div>
          </div>
        ) : null}

        {recent.length ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Recent generations (who, what, cost)</summary>
            <ul className="mt-2 divide-y rounded-md border">
              {recent.map((r) => (
                <li key={r.id} className="flex items-center gap-3 p-2">
                  {r.media_assets?.file_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={r.media_assets.file_url} alt="" className="h-10 w-14 rounded object-cover" />
                  ) : <div className="h-10 w-14 rounded bg-muted" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{r.prompt || r.media_assets?.title || r.kind}</div>
                    <div className="text-xs text-muted-foreground">
                      {new Date(r.created_at).toLocaleString()} · {r.kind} · {r.image_size} · {r.via}
                      {(r as any).profiles?.full_name ? ` · ${(r as any).profiles.full_name}` : ""}
                      {r.status !== "ok" ? <span className="text-destructive"> · {r.status}: {r.error}</span> : r.est_cost_usd ? ` · $${Number(r.est_cost_usd).toFixed(2)}` : ""}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

function PhotoPicker({ photos, value, onChange, single }: { photos: Photo[]; value: string[]; onChange: (ids: string[]) => void; single?: boolean }) {
  const [q, setQ] = useState("");
  const shown = photos.filter((p) => p.file_url && p.title.toLowerCase().includes(q.toLowerCase())).slice(0, 40);
  return (
    <div className="space-y-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search library images…" className="h-8" />
      <div className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6">
        {shown.map((p) => {
          const on = value.includes(p.id);
          return (
            <button key={p.id} type="button" title={p.title} onClick={() => onChange(single ? [p.id] : on ? value.filter((v) => v !== p.id) : [...value, p.id])} className={cn("overflow-hidden rounded-md border-2", on ? "border-[#b88a4a]" : "border-transparent")}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.file_url!} alt={p.title} className="aspect-square w-full object-cover" loading="lazy" />
            </button>
          );
        })}
        {!shown.length ? <p className="col-span-full text-xs text-muted-foreground">No images found.</p> : null}
      </div>
    </div>
  );
}

function SettingsPanel({ settings, call, onSaved }: { settings: Settings; call: (a: string, p?: Record<string, unknown>) => Promise<any>; onSaved: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [model, setModel] = useState(settings.model);
  const [cap, setCap] = useState(String(settings.dailyCap));
  const [budget, setBudget] = useState(settings.monthlyBudgetUsd === null ? "" : String(settings.monthlyBudgetUsd));
  const [brand, setBrand] = useState(settings.brandPreambleEnabled);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-md border p-4">
      <div className="font-medium">Gemini settings (Super Admin)</div>
      <div className="space-y-1.5">
        <Label>API key</Label>
        <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={settings.hasKey ? `Saved (…${settings.keyLast4}${settings.keySource === "env" ? ", from server env" : ""}). Paste to replace.` : "Paste the key from Google AI Studio"} />
        <p className="text-xs text-muted-foreground">Stored encrypted; never shown again. Needs a paid-tier AI Studio project.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-1.5"><Label>Model</Label><Input value={model} onChange={(e) => setModel(e.target.value)} /></div>
        <div className="space-y-1.5"><Label>Images per day (all users)</Label><Input type="number" min={0} value={cap} onChange={(e) => setCap(e.target.value)} /></div>
        <div className="space-y-1.5"><Label>Monthly budget, USD (blank = none)</Label><Input type="number" min={0} step="1" value={budget} onChange={(e) => setBudget(e.target.value)} /></div>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={brand} onChange={(e) => setBrand(e.target.checked)} />Add the MJG house style to new images by default</label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => act(async () => {
          await call("settings", { settings: { apiKey: key || undefined, model, dailyCap: Number(cap), monthlyBudgetUsd: budget === "" ? null : Number(budget), brandPreambleEnabled: brand } });
          setKey("");
          await onSaved();
          return "Saved.";
        })}>Save</Button>
        <Button size="sm" variant="outline" disabled={busy || !settings.hasKey} onClick={() => act(async () => (await call("test")).message)}>Test connection</Button>
        {settings.keySource === "dashboard" ? (
          <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => act(async () => {
            if (!window.confirm("Remove the saved API key?")) return "Kept.";
            await call("settings", { settings: { clearKey: true } });
            await onSaved();
            return "Key removed.";
          })}>Remove key</Button>
        ) : null}
      </div>
      {msg ? <p className="text-sm">{msg}</p> : null}
    </div>
  );
}
