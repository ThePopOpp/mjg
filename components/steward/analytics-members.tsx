"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDuration, type StewardReport } from "@/lib/steward/analytics-core";

type Member = StewardReport["members"][number];
type Key = "name" | "plan" | "firstUsed" | "lastUsed" | "visits" | "seconds" | "messages" | "approved";

const COLUMNS: { key: Key; label: string; numeric?: boolean }[] = [
  { key: "name", label: "Member" },
  { key: "plan", label: "Plan" },
  { key: "firstUsed", label: "First used" },
  { key: "lastUsed", label: "Last used" },
  { key: "visits", label: "Visits", numeric: true },
  { key: "seconds", label: "Time", numeric: true },
  { key: "messages", label: "Messages", numeric: true },
  { key: "approved", label: "Wording approved", numeric: true },
];

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Phoenix" });

export function AnalyticsMembers({ members, csvHref }: { members: Member[]; csvHref: string }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: Key; desc: boolean }>({ key: "seconds", desc: true });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return members
      .filter((m) => !q || `${m.name} ${m.email}`.toLowerCase().includes(q))
      .sort((a, b) => {
        const x = a[sort.key];
        const y = b[sort.key];
        const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
        return sort.desc ? -order : order;
      });
  }, [members, query, sort]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or email" aria-label="Search members" className="max-w-xs" />
        <Button asChild variant="outline" size="sm">
          <a href={csvHref} download>
            <Download className="mr-2 h-4 w-4" aria-hidden /> Download CSV
          </a>
        </Button>
      </div>
      {rows.length ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((c) => (
                  <TableHead key={c.key} className={c.numeric ? "text-right" : undefined} aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground"
                      onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : Boolean(c.numeric) || c.key.endsWith("Used") }))}
                    >
                      {c.label}
                      {sort.key === c.key ? sort.desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden /> : null}
                    </button>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow key={m.id}>
                  <TableCell>
                    <Link href={`/dashboard/steward/analytics/${m.id}`} className="font-medium hover:underline">
                      {m.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">{m.email}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{m.plan}</TableCell>
                  <TableCell className="whitespace-nowrap">{date(m.firstUsed)}</TableCell>
                  <TableCell className="whitespace-nowrap">{date(m.lastUsed)}</TableCell>
                  <TableCell className="text-right tabular-nums">{m.visits}</TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    {formatDuration(m.seconds)}
                    {m.estimated ? <span className="block text-xs text-muted-foreground">Estimated</span> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m.messages}</TableCell>
                  <TableCell className="text-right tabular-nums">{m.approved}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="py-6 text-center text-sm text-muted-foreground">{members.length ? "No one matches that search." : "No one used Steward in this period."}</p>
      )}
    </div>
  );
}
