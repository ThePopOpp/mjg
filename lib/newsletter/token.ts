import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Double opt-in for the newsletter. Asking on /newsletter only sends this
// signed link; nobody is subscribed until they open it and press Confirm
// (a POST, so an inbox's link scanner can't confirm on their behalf).

export const NEWSLETTER_CONSENT_TEXT =
  "Yes, send me the Stewardship Blueprint newsletter from Michael J. Gauthier: new articles, resources and occasional updates by email. I can unsubscribe at any time.";

export const CONFIRM_TTL_MS = 7 * 86_400_000;

function secret(): string {
  const own = process.env.EMAIL_UNSUBSCRIBE_SECRET?.trim();
  const base = own || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base) throw new Error("EMAIL_UNSUBSCRIBE_SECRET or SUPABASE_SERVICE_ROLE_KEY must be set.");
  return createHash("sha256").update(`mjg-newsletter-confirm:${base}`).digest("hex");
}

export function signNewsletterConfirm(email: string, firstName: string | null, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ e: email.trim().toLowerCase(), n: firstName ?? null, x: now + CONFIRM_TTL_MS, i: now })).toString("base64url");
  return `${payload}.${createHmac("sha256", secret()).update(payload).digest("base64url")}`;
}

export type ConfirmClaim = { email: string; firstName: string | null; requestedAt: number; expiresAt: number };

export function verifyNewsletterConfirm(token: string | null | undefined, now = Date.now()): ConfirmClaim | null {
  if (!token || token.length > 800) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret()).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { e?: unknown; n?: unknown; x?: unknown; i?: unknown };
    if (typeof d.e !== "string" || typeof d.x !== "number" || d.x < now) return null;
    return { email: d.e, firstName: typeof d.n === "string" ? d.n : null, requestedAt: typeof d.i === "number" ? d.i : 0, expiresAt: d.x };
  } catch {
    return null;
  }
}
