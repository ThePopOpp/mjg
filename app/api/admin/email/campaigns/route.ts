import { NextResponse } from "next/server";
import {
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  getCampaignStats,
  getMarketingSettings,
  listCampaigns,
  previewCampaign,
  renderCampaignPreview,
  resolveAudience,
  scheduleCampaign,
  sendCampaignTest,
  updateCampaign,
  updateMarketingSettings,
} from "@/lib/email/campaigns/server";
import { requireUserManager } from "@/lib/user-management/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Dashboard campaign actions (Super Admin / Admin). One endpoint, `action` picks the operation. */
export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  let actor: { id: string };
  try {
    actor = await requireUserManager(request, body.actionToken);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Not allowed." }, { status: 403 });
  }
  const id = typeof body.id === "string" ? body.id : "";
  try {
    switch (body.action) {
      case "list":
        return NextResponse.json({ campaigns: await listCampaigns(), settings: await getMarketingSettings() });
      case "get": {
        const [campaign, stats, preview] = await Promise.all([getCampaign(id), getCampaignStats(id), previewCampaign(id)]);
        return NextResponse.json({ campaign, stats, preview });
      }
      case "render":
        return NextResponse.json(await renderCampaignPreview(id));
      case "count": {
        const a = await resolveAudience(body.audience);
        return NextResponse.json({ summary: a.summary, eligible: a.recipients.length, excluded: a.excluded, sample: a.recipients.slice(0, 10).map((r) => r.email) });
      }
      case "create":
        return NextResponse.json({ campaign: await createCampaign(body.campaign ?? {}, actor.id) });
      case "update":
        return NextResponse.json({ campaign: await updateCampaign(id, body.campaign ?? {}, actor.id) });
      case "duplicate":
        return NextResponse.json({ campaign: await duplicateCampaign(id, actor.id) });
      case "delete":
        await deleteCampaign(id, actor.id);
        return NextResponse.json({ ok: true });
      case "test":
        return NextResponse.json(await sendCampaignTest(id, Array.isArray(body.to) ? body.to : String(body.to ?? "").split(/[,\s]+/), { actorId: actor.id }));
      case "schedule": {
        const when = body.sendAt ? new Date(body.sendAt) : new Date();
        if (Number.isNaN(when.getTime())) throw new Error("Invalid send time.");
        return NextResponse.json(await scheduleCampaign(id, when, actor.id));
      }
      case "cancel":
        return NextResponse.json(await cancelCampaign(id, actor.id));
      case "settings":
        return NextResponse.json({ settings: await updateMarketingSettings(body.settings ?? {}, actor.id) });
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed." }, { status: 400 });
  }
}
