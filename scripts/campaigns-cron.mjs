// Sends scheduled email campaigns in batches. Run by a Coolify scheduled task inside the app
// container on whatever cadence the owner sets: `node scripts/campaigns-cron.mjs`.
//
// It POSTs the app's own /api/admin/email/campaigns/send-due endpoint over localhost,
// authenticating with the EXPERIENCE_CRON_SECRET env var (the same shared secret used by
// the experiences cron — set it once on the app). The endpoint starts any scheduled campaigns
// whose time has passed and sends ~90 emails per run; run it every 2 minutes.
const port = process.env.PORT || 3000;
const secret = process.env.EXPERIENCE_CRON_SECRET;

if (!secret) {
  console.error("[campaigns-cron] EXPERIENCE_CRON_SECRET is not set in the container env.");
  process.exit(1);
}

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/admin/email/campaigns/send-due`, {
    method: "POST",
    headers: { "x-cron-secret": secret, "content-type": "application/json" },
    body: "{}",
  });
  const text = await res.text();
  console.log(`[campaigns-cron] ${res.status} ${text}`);
  if (!res.ok) process.exit(1);
} catch (err) {
  console.error("[campaigns-cron] request failed:", err);
  process.exit(1);
}
