import { NextResponse } from "next/server";
import { RANGES, type RangeKey } from "@/lib/analytics/queries";
import { getStewardReport } from "@/lib/steward/analytics";
import { membersCsv } from "@/lib/steward/analytics-core";
import { requireSuperAdmin } from "@/lib/user-management/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireSuperAdmin(request);
  } catch {
    return NextResponse.json({ error: "Super admin access is required." }, { status: 403 });
  }
  const q = new URL(request.url).searchParams;
  const range = (q.get("range") ?? "30d") as RangeKey;
  const report = await getStewardReport(RANGES[range] ?? 30, q.get("staff") === "1");
  // The leading mark makes Excel read accented names correctly.
  return new NextResponse(`﻿${membersCsv(report.members)}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="steward-members-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
