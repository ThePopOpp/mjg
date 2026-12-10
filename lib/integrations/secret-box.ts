import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Encrypts third-party API keys before they're stored in the database
// (AES-256-GCM). The key comes from INTEGRATIONS_ENCRYPTION_KEY, or is derived
// from the service-role key, so a leaked database row alone doesn't reveal it.
// Format: v1.<iv>.<tag>.<ciphertext> (base64url).

function key(): Buffer {
  const base = process.env.INTEGRATIONS_ENCRYPTION_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base) throw new Error("No encryption key configured (INTEGRATIONS_ENCRYPTION_KEY).");
  return createHash("sha256").update(`mjg-integrations:${base}`).digest();
}

export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), enc.toString("base64url")].join(".");
}

export function openSecret(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
