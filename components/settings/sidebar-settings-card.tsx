"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PanelLeft } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { UNHIDEABLE_NAV, visibleNav, type NavLeaf } from "@/components/layout/dashboard-nav";
import type { AppRole } from "@/lib/rbac/roles";

/**
 * Show or hide pages in the main sidebar, per account (follows you to every device).
 * Lists only pages this role can open. Hiding removes the link, not access: the page
 * still opens from search and its URL. Dashboard and Settings can't be hidden.
 */
export function SidebarSettingsCard({ role, initialHidden }: { role: AppRole; initialHidden: string[] }) {
  const router = useRouter();
  const token = useDashboardActionToken();
  const [hidden, setHidden] = useState<string[]>(initialHidden);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every page this role may open, grouped as in the sidebar (nothing hidden).
  const sections: { label: string; items: NavLeaf[] }[] = [];
  const top: NavLeaf[] = [];
  for (const e of visibleNav(role)) {
    if (e.kind === "group") sections.push({ label: e.label, items: e.items });
    else top.push(e);
  }
  if (top.length) sections.unshift({ label: "General", items: top });

  async function toggle(href: string, show: boolean) {
    const next = show ? hidden.filter((h) => h !== href) : [...hidden, href];
    const before = hidden;
    setHidden(next);
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/me/hidden-nav", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: next, actionToken: token }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || "Couldn't save.");
      router.refresh(); // re-render the sidebar from the saved list
    } catch (e) {
      setHidden(before);
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  }

  const hiddenCount = hidden.length;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PanelLeft className="h-4 w-4 text-primary" /> Sidebar
        </CardTitle>
        <CardDescription>
          Choose which pages appear in your main sidebar. Hidden pages still open from search (Ctrl/⌘ K), All Features and their links. This only changes
          your sidebar, not anyone else&apos;s.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {sections.map((s) => (
            <fieldset key={s.label} className="space-y-1.5">
              <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{s.label}</legend>
              {s.items.map((it) => {
                const locked = UNHIDEABLE_NAV.has(it.href);
                const shown = !hidden.includes(it.href);
                const Icon = it.icon;
                return (
                  <label key={it.href} className={`flex items-center justify-between gap-3 rounded-md px-2 py-1.5 ${locked ? "" : "cursor-pointer hover:bg-muted/60"}`}>
                    <span className={`flex min-w-0 items-center gap-2 text-sm ${shown ? "" : "text-muted-foreground line-through decoration-muted-foreground/50"}`}>
                      <Icon className="h-4 w-4 shrink-0" aria-hidden />
                      <span className="truncate">{it.label}</span>
                      {locked ? <span className="text-[11px] text-muted-foreground no-underline">(always shown)</span> : null}
                    </span>
                    <Switch checked={shown} disabled={locked || saving} onCheckedChange={(v) => toggle(it.href, v)} aria-label={`Show ${it.label} in the sidebar`} />
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {error ? <span className="text-red-600">{error} </span> : null}
          {hiddenCount ? `${hiddenCount} page${hiddenCount === 1 ? "" : "s"} hidden.` : "Everything is shown."} Saved to your account.
        </p>
      </CardContent>
    </Card>
  );
}
