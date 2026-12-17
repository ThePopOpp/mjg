import { SectionHeader } from "@/components/dashboard/section-header";
import { AutomationsList } from "@/components/automations/automations-list";
import { listAutomations } from "@/lib/automations/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automations — MJG Dashboard" };

// The MJG Automation Canvas: visual email and SMS automations. Separate from the
// existing email automations (Emails → Automations), which keep working as before.
export default async function AutomationsPage() {
  const automations = await listAutomations();
  return (
    <div className="space-y-6">
      <SectionHeader
        title="Automations"
        description="Build email and text automations on a canvas: pick a trigger, add waits, conditions and messages, test it on yourself, then publish. Claude and ChatGPT can build and explain them too, through the MJG connector."
      />
      <AutomationsList initial={automations} />
    </div>
  );
}
