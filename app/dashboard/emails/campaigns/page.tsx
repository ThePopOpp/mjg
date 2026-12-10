import { SectionHeader } from "@/components/dashboard/section-header";
import { CampaignsManager } from "@/components/emails/campaigns-manager";
import { EmailTabs } from "@/components/emails/email-tabs";
import { getMarketingSettings, listCampaigns } from "@/lib/email/campaigns/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export default async function EmailCampaignsPage() {
  const supabase = createSupabaseAdminClient();
  const [campaigns, settings, templates, tags] = await Promise.all([
    listCampaigns(),
    getMarketingSettings(),
    supabase.from("email_templates").select("id, name, subject").order("updated_at", { ascending: false }).limit(200),
    supabase.from("contacts").select("tags").not("tags", "is", null).is("deleted_at", null).limit(5000),
  ]);
  const tagSet = new Set<string>();
  for (const row of tags.data ?? []) for (const t of (row.tags as string[] | null) ?? []) tagSet.add(String(t).toLowerCase());

  return (
    <div className="space-y-6">
      <SectionHeader title="Emails" description="Draft, test, approve and schedule email campaigns; see delivery, opens, clicks and unsubscribes." />
      <EmailTabs active="campaigns" />
      <CampaignsManager
        initialCampaigns={JSON.parse(JSON.stringify(campaigns))}
        initialSettings={settings}
        templates={(templates.data ?? []).map((t) => ({ id: t.id, name: t.name, subject: t.subject }))}
        knownTags={[...tagSet].sort()}
      />
    </div>
  );
}
