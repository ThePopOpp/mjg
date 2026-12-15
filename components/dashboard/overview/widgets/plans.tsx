"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, CalendarDays, ClipboardList, ListTodo, type LucideIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useDashboardActionToken } from "@/components/layout/dashboard-action-token";
import { cn } from "@/lib/utils";
import type { PlanCardSummary, PlanCardTask, PlansPayload } from "@/lib/dashboard/overview/plans";
import { useOverview } from "../overview-context";
import { invalidateWidget, useWidgetData } from "../use-widget-data";
import { Empty, Load, Pill, Skeleton, WidgetCard, type WidgetProps } from "./kit";

// Plans cards for the Overview dashboard. All of them read source "plans" with the
// reader's own date, so the list, due and stat cards share one request; a Plan card
// adds ?plan= for its plan's tasks.

/** The browser's calendar date, YYYY-MM-DD (en-CA formats that way). */
const localToday = () => new Date().toLocaleDateString("en-CA");

function usePlans(refreshMs?: number, planId?: string | null) {
  const [today] = useState(localToday);
  return useWidgetData<PlansPayload>("plans", { today, plan: planId ?? undefined }, refreshMs);
}

const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;
const diff = (due: string, today: string) => Math.round(dayNum(due) - dayNum(today));
const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function dueLabel(due: string | null, today: string): { text: string; tone: "bad" | "warn" | "neutral" } {
  if (!due) return { text: "No date", tone: "neutral" };
  const d = diff(due, today);
  if (d < 0) return { text: d === -1 ? "1 day overdue" : `${-d} days overdue`, tone: "bad" };
  if (d === 0) return { text: "Due today", tone: "warn" };
  if (d === 1) return { text: "Tomorrow", tone: "warn" };
  if (d <= 7) return { text: new Date(`${due}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }), tone: "neutral" };
  return { text: shortDate(due), tone: "neutral" };
}

const PRIORITY: Record<string, { label: string; tone: "bad" | "warn" | "gold" | "neutral" } | undefined> = {
  urgent: { label: "Urgent", tone: "bad" },
  high: { label: "High", tone: "warn" },
};

function Dot({ color }: { color: string }) {
  return <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color || "#b88a4a" }} aria-hidden />;
}

function Progress({ done, total, color }: { done: number; total: number; color: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2" title={`${done} of ${total} tasks complete`}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color || "#b88a4a" }} />
      </div>
      <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">{pct}%</span>
    </div>
  );
}

/** Ticks a task complete through the Plans API (which re-checks edit access). */
function useCompleteTask(onDone: () => void) {
  const token = useDashboardActionToken();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function complete(task: PlanCardTask) {
    setBusy(task.id);
    setError(null);
    try {
      const res = await fetch(`/api/plans/${task.planId}/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "complete", actionToken: token }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message || "Couldn't complete that task.");
      invalidateWidget("plans");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't complete that task.");
    } finally {
      setBusy(null);
    }
  }
  return { complete, busy, error };
}

function TaskRow({ task, today, planName, planColor, stage, onComplete, busy }: { task: PlanCardTask; today: string; planName?: string; planColor?: string; stage?: string; onComplete: () => void; busy: boolean }) {
  const due = dueLabel(task.due, today);
  const pr = PRIORITY[task.priority];
  return (
    <li className="group -mx-2 flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted/50">
      <Checkbox className="mt-0.5" checked={false} disabled={busy} onCheckedChange={(v) => v && onComplete()} aria-label={`Mark “${task.title}” complete`} />
      <Link href={`/dashboard/plans/${task.planId}`} className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{task.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {planName ? (
            <>
              <Dot color={planColor ?? ""} />
              <span className="truncate">{planName}</span>
            </>
          ) : null}
          {stage ? <span className="truncate">{planName ? `· ${stage}` : stage}</span> : null}
        </span>
      </Link>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className={cn("text-xs tabular-nums", due.tone === "bad" ? "font-medium text-red-600 dark:text-red-400" : due.tone === "warn" ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{due.text}</span>
        {pr ? <Pill tone={pr.tone}>{pr.label}</Pill> : null}
      </span>
    </li>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; count?: number }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-1" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition",
            value === o.value ? "border-[#141211] bg-[#141211] text-[#f4f1ea] dark:border-[#f4f1ea] dark:bg-[#f4f1ea] dark:text-[#141211]" : "bg-card hover:bg-muted",
          )}
        >
          {o.label}
          {o.count !== undefined ? <span className="tabular-nums opacity-70">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

// ── My Plans ────────────────────────────────────────────────────────────────

export function PlansListWidget({ card, def }: WidgetProps) {
  const { setCardSettings } = useOverview();
  const scope = card.settings?.scope === "all" ? "all" : "mine";
  const state = usePlans(def.refreshMs);
  return (
    <WidgetCard
      icon={ClipboardList}
      title={def.title}
      href="/dashboard/plans"
      action={
        <Segmented
          label="Which plans"
          value={scope}
          onChange={(v) => setCardSettings(card.uid, { ...card.settings, scope: v })}
          options={[
            { value: "mine", label: "Mine" },
            { value: "all", label: "All" },
          ]}
        />
      }
    >
      <Load state={state} rows={4}>
        {(data) => {
          const list = [...data.plans.filter((p) => scope === "all" || p.mine)].sort(
            (a, b) => b.overdue - a.overdue || (a.nextDue ?? "9999").localeCompare(b.nextDue ?? "9999") || b.updatedAt.localeCompare(a.updatedAt),
          );
          if (!list.length)
            return (
              <Empty>
                No plans yet.{" "}
                <Link href="/dashboard/plans" className="font-medium text-foreground underline-offset-2 hover:underline">
                  Create one
                </Link>
              </Empty>
            );
          return (
            <ul className="space-y-1">
              {list.map((p) => (
                <PlanRow key={p.id} plan={p} today={data.today} />
              ))}
            </ul>
          );
        }}
      </Load>
    </WidgetCard>
  );
}

function PlanRow({ plan, today }: { plan: PlanCardSummary; today: string }) {
  const sub = [`${plan.open} open`, plan.targetDate ? `target ${shortDate(plan.targetDate)}` : null, plan.nextDue && plan.nextDue >= today ? `next due ${shortDate(plan.nextDue)}` : null].filter(Boolean).join(" · ");
  return (
    <li>
      <Link href={`/dashboard/plans/${plan.id}`} className="-mx-2 block rounded-lg px-2 py-2 transition hover:bg-muted/60">
        <span className="flex items-center gap-2">
          <Dot color={plan.color} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{plan.name}</span>
          {plan.overdue ? <Pill tone="bad">{plan.overdue} overdue</Pill> : null}
          {plan.dueWeek ? <Pill tone="warn">{plan.dueWeek} this week</Pill> : null}
        </span>
        <span className="mt-0.5 block truncate pl-[18px] text-xs text-muted-foreground">{sub}</span>
        <span className="mt-1.5 block pl-[18px]">
          <Progress done={plan.done} total={plan.total} color={plan.color} />
        </span>
      </Link>
    </li>
  );
}

// ── One plan ────────────────────────────────────────────────────────────────

export function PlanWidget({ card, def }: WidgetProps) {
  const { setCardSettings } = useOverview();
  const planId = typeof card.settings?.planId === "string" ? card.settings.planId : null;
  const stage = typeof card.settings?.groupId === "string" ? card.settings.groupId : "all";
  const onlyMine = card.settings?.onlyMine === true;
  const state = usePlans(def.refreshMs, planId);
  const { complete, busy, error } = useCompleteTask(state.reload);
  const set = (patch: Record<string, unknown>) => setCardSettings(card.uid, { ...card.settings, ...patch });

  const plan = state.data?.plans.find((p) => p.id === planId) ?? null;
  const tasks = useMemo(() => {
    const all = state.data?.plan?.id === planId ? state.data.plan.tasks : [];
    return all.filter((t) => (stage === "all" || t.groupId === stage) && (!onlyMine || t.mine));
  }, [state.data, planId, stage, onlyMine]);

  const picker = (
    <select
      className="h-8 w-full rounded-md border bg-background px-2 text-sm"
      value={planId ?? ""}
      onChange={(e) => set({ planId: e.target.value || null, groupId: null })}
      aria-label="Choose a plan"
    >
      <option value="">Choose a plan…</option>
      {(state.data?.plans ?? []).map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );

  if (!planId || (state.data && !plan)) {
    return (
      <WidgetCard icon={ClipboardList} title="Plan" href="/dashboard/plans">
        <Load state={state} rows={2}>
          {(data) => (
            <div className="space-y-3 py-2">
              <p className="text-sm text-muted-foreground">
                {planId ? "That plan was archived or you no longer have access. Choose another:" : data.plans.length ? "Pick the plan this card follows. Add the card again for each plan you work in." : "You don't have any plans yet."}
              </p>
              {data.plans.length ? picker : null}
            </div>
          )}
        </Load>
      </WidgetCard>
    );
  }

  return (
    <WidgetCard icon={ClipboardList} title={plan?.name ?? "Plan"} href={`/dashboard/plans/${planId}`} hrefLabel="Open plan">
      {!state.data || !plan ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-3">
          <Progress done={plan.done} total={plan.total} color={plan.color} />
          <div className="flex flex-wrap items-center gap-2">
            {plan.groups.length ? (
              <Segmented
                label="Stage"
                value={stage}
                onChange={(v) => set({ groupId: v === "all" ? null : v })}
                options={[{ value: "all", label: "All", count: plan.open }, ...plan.groups.map((g) => ({ value: g.id, label: g.name, count: g.open }))]}
              />
            ) : null}
            <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox checked={onlyMine} onCheckedChange={(v) => set({ onlyMine: v === true })} aria-label="Only my tasks" />
              Only mine
            </label>
          </div>
          {error ? <p className="text-xs text-red-600">{error}</p> : null}
          {tasks.length ? (
            <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
              {tasks.slice(0, 60).map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  today={state.data!.today}
                  stage={stage === "all" ? plan.groups.find((g) => g.id === t.groupId)?.name : undefined}
                  busy={busy === t.id}
                  onComplete={() => complete(t)}
                />
              ))}
            </ul>
          ) : (
            <Empty>{plan.open ? "No open tasks match these filters." : "Every task in this plan is complete."}</Empty>
          )}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">Change plan</summary>
            <div className="mt-2">{picker}</div>
          </details>
        </div>
      )}
    </WidgetCard>
  );
}

// ── Plan tasks due ───────────────────────────────────────────────────────────

type Bucket = "overdue" | "today" | "week" | "all";

export function PlanTasksDueWidget({ card, def }: WidgetProps) {
  const { setCardSettings } = useOverview();
  const state = usePlans(def.refreshMs);
  const { complete, busy, error } = useCompleteTask(state.reload);
  const saved = card.settings?.bucket;
  const [bucket, setBucket] = useState<Bucket | null>(saved === "overdue" || saved === "today" || saved === "week" || saved === "all" ? saved : null);

  return (
    <WidgetCard icon={ListTodo} title={def.title} href="/dashboard/plans">
      <Load state={state} rows={4}>
        {(data) => {
          const { today } = data;
          const weekEnd = dayNum(today) + 7;
          const inBucket = (t: PlanCardTask, b: Bucket) =>
            b === "all" ? true : !t.due ? false : b === "overdue" ? t.due < today : b === "today" ? t.due === today : dayNum(t.due) >= dayNum(today) && dayNum(t.due) <= weekEnd;
          // Open on the most urgent non-empty bucket unless the reader picked one.
          const active: Bucket = bucket ?? (data.counts.overdue ? "overdue" : data.counts.today ? "today" : data.counts.week ? "week" : "all");
          const shown = data.myTasks.filter((t) => inBucket(t, active));
          const byPlan = new Map(data.plans.map((p) => [p.id, p]));
          const pick = (b: Bucket) => {
            setBucket(b);
            setCardSettings(card.uid, { ...card.settings, bucket: b });
          };
          return (
            <div className="flex h-full min-h-0 flex-col gap-3">
              <Segmented
                label="When"
                value={active}
                onChange={pick}
                options={[
                  { value: "overdue", label: "Overdue", count: data.counts.overdue },
                  { value: "today", label: "Today", count: data.counts.today },
                  { value: "week", label: "Next 7 days", count: data.counts.week },
                  { value: "all", label: "All", count: data.counts.open },
                ]}
              />
              {error ? <p className="text-xs text-red-600">{error}</p> : null}
              {shown.length ? (
                <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                  {shown.slice(0, 60).map((t) => {
                    const p = byPlan.get(t.planId);
                    return <TaskRow key={t.id} task={t} today={today} planName={p?.name} planColor={p?.color} stage={p?.groups.find((g) => g.id === t.groupId)?.name} busy={busy === t.id} onComplete={() => complete(t)} />;
                  })}
                </ul>
              ) : (
                <Empty>{data.counts.open ? "Nothing here. Nice work." : "No open plan tasks assigned to you."}</Empty>
              )}
            </div>
          );
        }}
      </Load>
    </WidgetCard>
  );
}

// ── Stat tiles ──────────────────────────────────────────────────────────────

function makePlanTile(icon: LucideIcon, pick: (d: PlansPayload) => { value: number; detail: string; bad?: boolean }) {
  return function PlanTile({ def }: WidgetProps) {
    const state = usePlans(def.refreshMs);
    const v = state.data ? pick(state.data) : null;
    const Icon = icon;
    return (
      <Link
        href="/dashboard/plans"
        className="group flex h-full min-h-[118px] flex-col justify-between rounded-2xl border bg-card p-4 shadow-sm transition hover:-translate-y-0.5 hover:border-[#b88a4a]/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0"
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-medium text-muted-foreground">{def.title}</p>
          <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", v?.bad ? "bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-300" : "bg-[#b88a4a]/15 text-[#9a7038] dark:text-[#d9b27a]")}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        </div>
        {v ? (
          <div>
            <p className={cn("text-3xl font-semibold tabular-nums tracking-tight", v.bad && "text-red-600 dark:text-red-400")}>{v.value}</p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{v.detail}</p>
          </div>
        ) : state.error ? (
          <p className="text-xs text-red-600">{state.error}</p>
        ) : (
          <div className="space-y-1.5">
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-24" />
          </div>
        )}
      </Link>
    );
  };
}

export const PlanOverdueTile = makePlanTile(AlertTriangle, (d) => ({
  value: d.counts.overdue,
  detail: d.counts.overdue ? `Across ${new Set(d.myTasks.filter((t) => t.due && t.due < d.today).map((t) => t.planId)).size} plan(s)` : "Nothing overdue",
  bad: d.counts.overdue > 0,
}));

export const PlanWeekTile = makePlanTile(CalendarDays, (d) => ({
  value: d.counts.week,
  detail: d.counts.today ? `${d.counts.today} due today` : `${d.counts.open} open in all`,
}));

export const PLAN_ICONS = { list: ClipboardList, plan: ClipboardList, due: CalendarClock, overdue: AlertTriangle, week: CalendarDays };
