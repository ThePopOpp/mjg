import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/user-management/auth";

// Shared plumbing for the Automation Canvas API routes (Super Admin only).

export async function staff(request: Request, body?: { actionToken?: string | null }) {
  return requireSuperAdmin(request, body?.actionToken ?? request.headers.get("x-mjg-action-token"));
}

export function fail(error: unknown, fallback = "Something went wrong.") {
  const message = error instanceof Error ? error.message : fallback;
  const status = /permission|required/i.test(message) ? 403 : message === "Automation not found." ? 404 : 400;
  return NextResponse.json({ error: message }, { status });
}
