import Link from "next/link";
import { redirect } from "next/navigation";
import { Clock, Eye, MessageSquare, Timer, UserPlus, UsersRound } from "lucide-react";
import { BarList, TrendChart } from "@/components/analytics/charts";
import { Panel, Stat } from "@/components/analytics/panels";
import { SectionHeader } from "@/components/dashboard/section-header";
import { AnalyticsMembers } from "@/components/steward/analytics-members";
import { RANGES, type RangeKey } from "@/lib/analytics/queries";
import { getCurrentProfile } from "@/lib/auth/server";
import { ROLES } from "@/lib/rbac/roles";
import { getStewardReport } from "@/lib/steward/analytics";
import { formatDuration } from "@/lib/steward/analytics-core";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Steward Analytics — MJG Dashboard" };

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Phoenix" });
const share = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const returned = (r: { eligible: number; returned: number }) =>
  r.eligible ? `${share(r.returned, r.eligible)} of ${r.eligible} ${r.eligible === 1 ? "member" : "members"}` : "Too early to tell";

export default async function StewardAnalyticsPage({ searchParams }: { searchParams: Promise<{ range?: string; staff?: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile || profile.role !== ROLES.SUPER_ADMIN) redirect("/access-restricted");

  const params = await searchParams;
  const range: RangeKey = params.range && params.range in RANGES ? (params.range as RangeKey) : "30d";
  const staff = params.staff === "1";
  const days = RANGES[range];
  const r = await getStewardReport(days, staff);
  const href = (next: { range?: string; staff?: boolean }) => `/dashboard/steward/analytics?range=${next.range ?? range}${(next.staff ?? staff) ? "&staff=1" : ""}`;
  const k = r.kpis;
  const tab = (on: boolean) => cn("rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors", on ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground");

  return (
    <div className="space-y-6">
      <SectionHeader title="Steward Analytics" description="Who uses Steward, how often, and for how long. This page never shows what members say." />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex gap-1 rounded-lg border bg-card p-1" aria-label="Date range">
          {(Object.keys(RANGES) as RangeKey[]).map((x) => (
            <Link key={x} href={href({ range: x })} className={tab(range === x)} aria-current={range === x ? "true" : undefined}>
              {x === "365d" ? "12m" : x}
            </Link>
          ))}
        </nav>
        <nav className="flex gap-1 rounded-lg border bg-card p-1" aria-label="Who is counted">
          <Link href={href({ staff: false })} className={tab(!staff)} aria-current={!staff ? "true" : undefined}>
            Members only
          </Link>
          <Link href={href({ staff: true })} className={tab(staff)} aria-current={staff ? "true" : undefined}>
            Include staff
          </Link>
        </nav>
      </div>

      {r.hasEstimates ? (
        <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
          Some time here is estimated from when messages were sent, because time tracking {r.measuredSince ? `only began ${date(r.measuredSince)}` : "was just added"}. The
          real time was probably longer.
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Stat label="Active members" kpi={k.active} icon={UsersRound} />
        <Stat label="New members" kpi={k.newMembers} icon={UserPlus} detail="First time using Steward" />
        <Stat label="Messages sent" kpi={k.messages} icon={MessageSquare} detail={`In ${r.health.chats} ${r.health.chats === 1 ? "chat" : "chats"}`} />
        <Stat label="Visits" kpi={k.visits} icon={Eye} detail="A visit ends after 30 quiet minutes" />
        <Stat label="Total time" kpi={k.seconds} icon={Clock} format={formatDuration} detail="Active time only, not idle tabs" />
        <Stat label="Average visit" kpi={k.avgSeconds} icon={Timer} format={formatDuration} />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel title="Active members per day" description={`Last ${days} days, Arizona time.`}>
          <TrendChart points={r.activeByDay} days={days} label="Members" />
        </Panel>
        <Panel title="Minutes per day" description={`Last ${days} days, Arizona time.`}>
          <TrendChart points={r.minutesByDay} days={days} label="Minutes" />
        </Panel>
      </div>

      <Panel title="Members" description="Everyone who used Steward in this period. Select a name to see their visits.">
        <AnalyticsMembers members={r.members} csvHref={`/api/admin/steward-analytics/csv?range=${range}${staff ? "&staff=1" : ""}`} />
      </Panel>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel title="Getting started" description="How far this period's members have gone so far.">
          <BarList
            valueLabel="members"
            items={[
              { key: "Opened Steward", value: r.funnel.opened },
              { key: "Sent a message", value: r.funnel.messaged, detail: share(r.funnel.messaged, r.funnel.opened) },
              { key: "Came back another day", value: r.funnel.returned, detail: share(r.funnel.returned, r.funnel.opened) },
              { key: "Approved Blueprint wording", value: r.funnel.approved, detail: share(r.funnel.approved, r.funnel.opened) },
            ]}
          />
        </Panel>
        <Panel title="Coming back" description="All-time: members who returned on a later day. Leaves out people who are still too new to count.">
          <BarList
            valueLabel="members"
            items={[
              { key: "Within 7 days", value: r.returning.d7.returned, detail: returned(r.returning.d7) },
              { key: "Within 30 days", value: r.returning.d30.returned, detail: returned(r.returning.d30) },
            ]}
          />
        </Panel>
        <Panel title="Busiest days" description="Messages by day of the week, Arizona time.">
          <BarList items={r.weekdays} valueLabel="messages" />
        </Panel>
        <Panel title="Busiest hours" description="Messages by hour, Arizona time.">
          <BarList items={r.hours} valueLabel="messages" empty="No messages in this period." />
        </Panel>
        <Panel title="Features used" description="How often Steward used each one while replying.">
          <BarList
            valueLabel="times"
            items={[
              { key: "Looked at the Blueprint", value: r.tools.blueprint },
              { key: "Looked at assessments", value: r.tools.assessments },
              { key: "Searched the teaching library", value: r.tools.library },
              { key: "Suggested Blueprint wording", value: r.tools.suggestions },
            ]}
          />
          <p className="mt-3 text-sm text-muted-foreground">
            Suggestions: {r.decisions.approved} approved, {r.decisions.edited} edited, {r.decisions.declined} declined.
          </p>
        </Panel>
        <Panel title="Where time goes" description="Minutes in each part of Steward. Estimated time all counts as Chat.">
          <BarList
            valueLabel="minutes"
            items={[
              { key: "Chat", value: Math.round(r.areas.chat / 60) },
              { key: "Blueprint", value: Math.round(r.areas.blueprint / 60) },
              { key: "More", value: Math.round(r.areas.more / 60) },
            ]}
          />
          {r.devices.length ? <p className="mt-3 text-sm text-muted-foreground">Visits by device: {r.devices.map((d) => `${d.key} ${d.value}`).join(", ")}.</p> : null}
        </Panel>
        <Panel title="Reply health" description="How well Steward is answering.">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {[
              ["Replies", r.health.replies.toLocaleString()],
              ["Failed", r.health.failed.toLocaleString()],
              ["Not finished", r.health.unfinished.toLocaleString()],
              ["Average reply", r.health.avgReplySeconds === null ? "–" : `${r.health.avgReplySeconds}s`],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {r.health.tokens.length ? (
            <ul className="mt-4 space-y-1 border-t pt-3 text-sm">
              {r.health.tokens.map((t) => (
                <li key={t.model} className="flex flex-wrap justify-between gap-x-3">
                  <span>{t.model}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {t.input.toLocaleString()} tokens in · {t.output.toLocaleString()} out
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>
        <Panel title="Gone quiet" description="Members with paid access who haven't used Steward in 14 days.">
          {r.quiet.length ? (
            <ul className="divide-y text-sm">
              {r.quiet.map((q) => (
                <li key={q.id} className="flex flex-wrap justify-between gap-x-3 py-2">
                  <span>
                    <Link href={`/dashboard/steward/analytics/${q.id}`} className="font-medium hover:underline">
                      {q.name}
                    </Link>{" "}
                    <span className="text-muted-foreground">· {q.plan}</span>
                  </span>
                  <span className="text-muted-foreground">{q.lastUsed ? `Last used ${date(q.lastUsed)}` : "No use recorded"}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">No one has gone quiet.</p>
          )}
        </Panel>
      </div>

      <p className="text-xs text-muted-foreground">
        Details are kept for 13 months. Only super admins can open this page.{" "}
        <Link href="/dashboard/steward" className="font-medium text-primary hover:underline">
          Steward settings
        </Link>
      </p>
    </div>
  );
}
