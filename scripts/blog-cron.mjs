// Releases due scheduled blog articles (marks them published). Run by a Coolify scheduled task inside the app
// container on whatever cadence the owner sets: `node scripts/blog-cron.mjs`.
//
// It POSTs the app's own /api/admin/blog/publish-due endpoint over localhost,
// authenticating with the EXPERIENCE_CRON_SECRET env var (the same shared secret used by
// the experiences cron — set it once on the app). The endpoint publishes any scheduled articles
// whose time has passed; every 5 minutes is plenty.
const port = process.env.PORT || 3000;
const secret = process.env.EXPERIENCE_CRON_SECRET;

if (!secret) {
  console.error("[blog-cron] EXPERIENCE_CRON_SECRET is not set in the container env.");
  process.exit(1);
}

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/admin/blog/publish-due`, {
    method: "POST",
    headers: { "x-cron-secret": secret, "content-type": "application/json" },
    body: "{}",
  });
  const text = await res.text();
  console.log(`[blog-cron] ${res.status} ${text}`);
  if (!res.ok) process.exit(1);
} catch (err) {
  console.error("[blog-cron] request failed:", err);
  process.exit(1);
}
