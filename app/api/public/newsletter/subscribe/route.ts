import { NextResponse } from "next/server";
import { normalizeEmail } from "@/lib/email/suppression";
import { requestNewsletter } from "@/lib/newsletter/server";

// /newsletter form. Sends the confirmation email (double opt-in); subscribes no one.
// Spam: a honeypot field, one confirmation email per address per 10 minutes
// (lib/newsletter/server.ts), and at most 10 requests per network per 10 minutes.
// The answer never reveals whether an address is already subscribed.

export const dynamic = "force-dynamic";

const WINDOW_MS = 10 * 60_000;
const PER_IP = 10;
const hits = new Map<string, number[]>();

function limited(ip: string | null) {
  if (!ip) return false;
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return recent.length > PER_IP;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "Something went wrong sending the form. Please try again." }, { status: 400 });
  if (str(body.website, 300)) return NextResponse.json({ ok: true });

  const email = normalizeEmail(str(body.email, 254));
  const firstName = str(body.firstName, 80) || null;
  const fields: Record<string, string> = {};
  if (!email) fields.email = "Please enter a valid email address.";
  if (firstName && /[<>{}]|https?:/i.test(firstName)) fields.firstName = "Please enter just your first name.";
  if (Object.keys(fields).length) return NextResponse.json({ ok: false, fields }, { status: 400 });

  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || null;
  if (limited(ip)) return NextResponse.json({ ok: false, error: "Too many requests from your network. Please wait a few minutes and try again." }, { status: 429 });

  try {
    const result = await requestNewsletter({ email: email!, firstName });
    if (result.reason === "send_failed") {
      return NextResponse.json({ ok: false, error: "We couldn't send the confirmation email just now. Please try again in a moment." }, { status: 502 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[newsletter] request failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ ok: false, error: "We couldn't complete your request just now. Please try again in a moment." }, { status: 500 });
  }
}
