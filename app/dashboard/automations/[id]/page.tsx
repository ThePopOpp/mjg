import { notFound } from "next/navigation";
import { AutomationStudio } from "@/components/automations/automation-studio";
import { getCurrentProfile } from "@/lib/auth/server";
import { builderOptions, getAutomation } from "@/lib/automations/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automation — MJG Dashboard" };

export default async function AutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [automation, options, profile] = await Promise.all([getAutomation(id).catch(() => null), builderOptions(), getCurrentProfile()]);
  if (!automation || automation.archived_at) notFound();
  return (
    <AutomationStudio
      initial={{
        id: automation.id, name: automation.name, status: automation.status, enrollment: automation.enrollment, daily_cap: automation.daily_cap,
        description: automation.description, draft_rev: automation.draft_rev, draft: automation.draft, published: automation.published,
        publishedVersion: automation.publishedVersion, updated_at: automation.updated_at,
        versions: automation.versions.map((v) => ({ id: v.id, version: v.version, note: v.note, created_at: v.created_at })),
      }}
      options={options}
      me={{ email: profile?.email ?? "", first_name: profile?.firstName || null }}
    />
  );
}
