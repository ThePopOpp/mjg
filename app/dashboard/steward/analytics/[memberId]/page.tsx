import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Panel } from "@/components/analytics/panels";
import { SectionHeader } from "@/components/dashboard/section-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCurrentProfile } from "@/lib/auth/server";
import { ROLES } from "@/lib/rbac/roles";
import { loadStewardUsage } from "@/lib/steward/analytics";
import { formatDuration, visitSeconds } from "@/lib/steward/analytics-core";

export const dynamic = "force-dynamic";
export const metadata = { title: "Member usage — Steward Analytics" };

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" });

export default async function StewardMemberPage({ params }: { params: Promise<{ memberId: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile || profile.role !== ROLES.SUPER_ADMIN) redirect("/access-restricted");
  const { memberId } = await params;

  const usage = await loadStewardUsage();
  const person = usage.people.find((p) => p.id === memberId);
  if (!person) notFound();
  const turns = usage.turns.filter((t) => t.profile_id === memberId);
  const visits = usage.visits.filter((v) => v.profile_id === memberId).sort((a, b) => b.started_at.localeCompare(a.started_at));
  // A reply can start just outside the recorded signals, so allow a minute either side.
  const during = (start: string, end: string) =>
    turns.filter((t) => Date.parse(t.started_at) >= Date.parse(start) - 60_000 && Date.parse(t.started_at) <= Date.parse(end) + 60_000).length;

  return (
    <div className="space-y-6">
      <Link href="/dashboard/steward/analytics" className="text-sm font-medium text-primary hover:underline">
        ← Steward Analytics
      </Link>
      <SectionHeader
        title={person.name}
        description={`${person.email} · ${person.plan} · ${turns.length} ${turns.length === 1 ? "message" : "messages"} · ${formatDuration(visits.reduce((n, v) => n + visitSeconds(v), 0))} in total`}
      />
      <Panel title="Visits" description="Arizona time. What was said is never shown.">
        {visits.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead className="text-right">Time</TableHead>
                  <TableHead className="text-right">Chat</TableHead>
                  <TableHead className="text-right">Blueprint</TableHead>
                  <TableHead className="text-right">More</TableHead>
                  <TableHead className="text-right">Messages</TableHead>
                  <TableHead>Device</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visits.map((v) => (
                  <TableRow key={v.started_at}>
                    <TableCell className="whitespace-nowrap">{when(v.started_at)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatDuration(visitSeconds(v))}
                      {v.estimated ? <span className="block text-xs text-muted-foreground">Estimated</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(v.chat_seconds)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(v.blueprint_seconds)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(v.more_seconds)}</TableCell>
                    <TableCell className="text-right tabular-nums">{during(v.started_at, v.last_seen_at)}</TableCell>
                    <TableCell className="capitalize">{v.device ?? "–"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">No visits recorded.</p>
        )}
      </Panel>
    </div>
  );
}
