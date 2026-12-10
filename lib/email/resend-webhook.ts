import { createHmac, timingSafeEqual } from "node:crypto";

// Resend signs webhooks with Svix: HMAC-SHA256 over "id.timestamp.body" using
// the base64 part of the whsec_ secret; the svix-signature header holds one or
// more space-separated "v1,<base64>" values.

const TOLERANCE_S = 5 * 60;

export function verifySvix(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowMs = Date.now(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > TOLERANCE_S) return false;
  let key: Buffer;
  try {
    key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  } catch {
    return false;
  }
  const expected = Buffer.from(createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64"));
  return signature.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type ResendEvent = {
  type: string;
  created_at?: string;
  data?: { email_id?: string; to?: string[] | string; bounce?: { type?: string; subType?: string; message?: string }; click?: { link?: string } };
};

/** What a Resend event means for a campaign recipient row. */
export function recipientUpdate(event: ResendEvent, at: string): { set: Record<string, unknown>; counter?: "open_count" | "click_count"; suppress?: "bounce" | "complaint" } | null {
  switch (event.type) {
    case "email.delivered":
      return { set: { delivered_at: at } };
    case "email.opened":
      return { set: { opened_at: at }, counter: "open_count" };
    case "email.clicked":
      return { set: { clicked_at: at }, counter: "click_count" };
    case "email.bounced": {
      const hard = !/transient|temporary/i.test(event.data?.bounce?.type ?? "");
      return { set: { bounced_at: at, bounce_type: hard ? "hard" : "soft" }, suppress: hard ? "bounce" : undefined };
    }
    case "email.complained":
      return { set: { complained_at: at }, suppress: "complaint" };
    case "email.failed":
      return { set: { status: "failed", error: "Rejected by the email provider." } };
    default:
      return null;
  }
}
