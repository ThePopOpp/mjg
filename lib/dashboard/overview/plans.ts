import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { listPlansForActor } from "@/lib/plans/data";
import type { PlanActor } from "@/lib/plans/auth";
import type { TaskPriority, TaskStatus } from "@/lib/plans/types";

// Data for the Plans cards on the Overview dashboard (source "plans").
//
// Visibility comes from listPlansForActor(), the same rule the Plans pages use, so a
// card can never show a plan its reader couldn't open. "Today" is the reader's own
// calendar date (sent by the browser) because due dates are plain dates and the
// server runs in UTC: an Arizona evening is already tomorrow there.

export type PlanCardTask = {
  id: string;
  planId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  due: string | null;
  groupId: string | null;
  mine: boolean;
};

export type PlanCardSummary = {
  id: string;
  name: string;
  color: string;
  ownerName: string | null;
  targetDate: string | null;
  updatedAt: string;
  total: number;
  done: number;
  open: number;
  overdue: number;
  dueWeek: number;
  /** Next open due date. */
  nextDue: string | null;
  /** You own it, are a member, or have a task in it. */
  mine: boolean;
  groups: { id: string; name: string; open: number }[];
};

export type PlansPayload = {
  today: string;
  plans: PlanCardSummary[];
  /** Open tasks that are yours: assigned to you, or unassigned in a plan you own. */
  myTasks: PlanCardTask[];
  counts: { open: number; overdue: number; today: number; week: number };
  /** Every open task of the plan asked for with ?plan=, when you can see it. */
  plan: { id: string; tasks: PlanCardTask[] } | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** YYYY-MM-DD plus n days, without time zones getting involved. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function asToday(v: string | null | undefined, now = new Date()): string {
  return v && DATE.test(v) ? v : now.toISOString().slice(0, 10);
}

/** Open tasks first by due date (undated last), then by title. */
export function byDue(a: { due: string | null; title: string }, b: { due: string | null; title: string }) {
  if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
  if (a.due && !b.due) return -1;
  if (!a.due && b.due) return 1;
  return a.title.localeCompare(b.title);
}

type TaskRow = { id: string; plan_id: string; title: string; status: TaskStatus; priority: TaskPriority; due_date: string | null; group_id: string | null };

/** Pure: turn rows into the payload. Exported for tests. */
export function summarizePlans(input: {
  actorId: string;
  today: string;
  plans: { id: string; name: string; color: string; owner_id: string; owner: { name: string } | null; target_date: string | null; updated_at: string }[];
  tasks: TaskRow[];
  assignees: { task_id: string; user_id: string }[];
  groups: { id: string; plan_id: string; name: string; position: number }[];
  memberPlanIds: Set<string>;
  planId?: string | null;
}): PlansPayload {
  const { actorId, today } = input;
  const weekEnd = addDays(today, 7);
  const assigneesByTask = new Map<string, string[]>();
  for (const a of input.assignees) assigneesByTask.set(a.task_id, [...(assigneesByTask.get(a.task_id) ?? []), a.user_id]);
  const ownerOf = new Map(input.plans.map((p) => [p.id, p.owner_id]));

  const toCard = (t: TaskRow): PlanCardTask => {
    const who = assigneesByTask.get(t.id) ?? [];
    return {
      id: t.id,
      planId: t.plan_id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      due: t.due_date,
      groupId: t.group_id,
      mine: who.includes(actorId) || (!who.length && ownerOf.get(t.plan_id) === actorId),
    };
  };

  const open = input.tasks.filter((t) => t.status !== "complete").map(toCard);

  const plans: PlanCardSummary[] = input.plans.map((p) => {
    const all = input.tasks.filter((t) => t.plan_id === p.id);
    const openHere = open.filter((t) => t.planId === p.id);
    const dated = openHere.filter((t) => t.due).map((t) => t.due as string).sort();
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      ownerName: p.owner?.name ?? null,
      targetDate: p.target_date,
      updatedAt: p.updated_at,
      total: all.length,
      done: all.length - openHere.length,
      open: openHere.length,
      overdue: dated.filter((d) => d < today).length,
      dueWeek: dated.filter((d) => d >= today && d <= weekEnd).length,
      nextDue: dated[0] ?? null,
      mine: p.owner_id === actorId || input.memberPlanIds.has(p.id) || openHere.some((t) => t.mine),
      groups: input.groups
        .filter((g) => g.plan_id === p.id)
        .sort((a, b) => a.position - b.position)
        .map((g) => ({ id: g.id, name: g.name, open: openHere.filter((t) => t.groupId === g.id).length })),
    };
  });

  const myTasks = open.filter((t) => t.mine).sort((a, b) => byDue({ due: a.due, title: a.title }, { due: b.due, title: b.title }));
  const counts = {
    open: myTasks.length,
    overdue: myTasks.filter((t) => t.due && t.due < today).length,
    today: myTasks.filter((t) => t.due === today).length,
    week: myTasks.filter((t) => t.due && t.due >= today && t.due <= weekEnd).length,
  };

  const planId = input.planId && plans.some((p) => p.id === input.planId) ? input.planId : null;
  return {
    today,
    plans,
    myTasks: myTasks.slice(0, 150),
    counts,
    plan: planId ? { id: planId, tasks: open.filter((t) => t.planId === planId).sort(byDue).slice(0, 300) } : null,
  };
}

export async function loadPlansCards(actor: PlanActor, opts: { today?: string | null; planId?: string | null }): Promise<PlansPayload> {
  const today = asToday(opts.today);
  const planId = opts.planId && UUID.test(opts.planId) ? opts.planId : null;
  const visible = await listPlansForActor(actor);
  if (!visible.length) return summarizePlans({ actorId: actor.id, today, plans: [], tasks: [], assignees: [], groups: [], memberPlanIds: new Set() });

  const db = createSupabaseAdminClient();
  const ids = visible.map((p) => p.id);
  const [tasksRes, groupsRes, membersRes] = await Promise.all([
    db.from("plan_tasks").select("id, plan_id, title, status, priority, due_date, group_id").in("plan_id", ids).is("archived_at", null).limit(5000),
    db.from("plan_groups").select("id, plan_id, name, position").in("plan_id", ids),
    db.from("plan_members").select("plan_id").eq("user_id", actor.id),
  ]);
  if (tasksRes.error) throw tasksRes.error;
  const tasks = (tasksRes.data ?? []) as TaskRow[];
  const openIds = tasks.filter((t) => t.status !== "complete").map((t) => t.id);

  // Assignees for open tasks, in chunks so a long id list stays inside URL limits.
  const assignees: { task_id: string; user_id: string }[] = [];
  for (let i = 0; i < openIds.length; i += 300) {
    const { data } = await db.from("plan_task_assignees").select("task_id, user_id").in("task_id", openIds.slice(i, i + 300));
    assignees.push(...((data ?? []) as { task_id: string; user_id: string }[]));
  }

  return summarizePlans({
    actorId: actor.id,
    today,
    plans: visible,
    tasks,
    assignees,
    groups: (groupsRes.data ?? []) as { id: string; plan_id: string; name: string; position: number }[],
    memberPlanIds: new Set(((membersRes.data ?? []) as { plan_id: string }[]).map((m) => m.plan_id)),
    planId,
  });
}
