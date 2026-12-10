import { escapeHtml } from "@/lib/content/blog-render";
import { getCampaign, renderCampaignPreview, verifyCampaignPreview } from "@/lib/email/campaigns/server";

export const dynamic = "force-dynamic";

// Signed web preview of a campaign email, for approval (campaign_preview issues
// the link). Shows the branded email as recipients will get it, with a small
// bar on top naming the subject and status. Never indexed or cached.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };
  const page = (title: string, msg: string, status: number) =>
    new Response(`<!doctype html><title>${title}</title><p style="font-family:sans-serif;padding:2rem">${msg}</p>`, { status, headers });

  if (!verifyCampaignPreview(id, exp, sig)) return page("Preview expired", "This preview link has expired or isn't valid. Ask for a new one.", 403);
  const campaign = await getCampaign(id).catch(() => null);
  if (!campaign) return page("Not found", "This campaign no longer exists.", 404);
  const mail = await renderCampaignPreview(id);
  const bar =
    `<div style="font-family:Arial,sans-serif;background:#1f1a14;color:#f5efe6;padding:10px 16px;font-size:13px;line-height:1.5">` +
    `<strong style="color:#c9aa70">Campaign preview</strong> · ${escapeHtml(campaign.status)} · Subject: <strong>${escapeHtml(mail.subject)}</strong>` +
    `<br><span style="opacity:.75">Shown with the name “Friend”. Link expires ${escapeHtml(new Date(exp).toUTCString())}.</span></div>`;
  const html = /<body[^>]*>/i.test(mail.html) ? mail.html.replace(/<body([^>]*)>/i, `<body$1>${bar}`) : bar + mail.html;
  return new Response(html.replace(/<head>/i, `<head><meta name="robots" content="noindex,nofollow">`), { headers });
}
