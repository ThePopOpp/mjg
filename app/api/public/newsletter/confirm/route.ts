import { NextResponse } from "next/server";
import { confirmNewsletter } from "@/lib/newsletter/server";

// Confirms a newsletter subscription from the link in the confirmation email.
// POST only (the /newsletter/confirm page's button): opening the link changes
// nothing, so inbox link scanners can't subscribe anyone.

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { t?: unknown };
  const token = typeof body.t === "string" ? body.t : "";
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null;
  try {
    const result = await confirmNewsletter(token, { ip, userAgent: request.headers.get("user-agent") });
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error === "blocked" ? "This address can't be subscribed online. Please contact us." : "This confirmation link has expired or isn't valid. Please sign up again." },
        { status: 400 },
      );
    }
    return NextResponse.json({ ok: true, already: result.already });
  } catch (error) {
    console.error("[newsletter] confirm failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ ok: false, error: "We couldn't confirm that just now. Please try again." }, { status: 500 });
  }
}
