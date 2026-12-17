// Runs the Automation Canvas: enrols people from each active automation's trigger and
// resumes runs whose wait is over. Coolify scheduled task `automations-run-due`,
// every 5 minutes: `node scripts/automations-cron.mjs`.
//
// It POSTs the app's own /api/admin/automations/run-due endpoint over localhost,
// authenticating with the EXPERIENCE_CRON_SECRET env var (the same shared secret the
// other crons use).
const port = process.env.PORT || 3000;
const secret = process.env.EXPERIENCE_CRON_SECRET;

if (!secret) {
  console.error("[automations-cron] EXPERIENCE_CRON_SECRET is not set in the container env.");
  process.exit(1);
}

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/admin/automations/run-due`, {
    method: "POST",
    headers: { "x-cron-secret": secret, "content-type": "application/json" },
    body: "{}",
  });
  const text = await res.text();
  console.log(`[automations-cron] ${res.status} ${text}`);
  if (!res.ok) process.exit(1);
} catch (err) {
  console.error("[automations-cron] request failed:", err);
  process.exit(1);
}
