import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cleanUsageRecord } from "@/lib/steward/usage-record";

/** Called by the Steward container (tool "usage.record"). The profile is the one it verified. */
export async function recordStewardUsage(profileId: string, args: unknown): Promise<{ recorded: boolean }> {
  const r = cleanUsageRecord(args);
  if (!r) return { recorded: false };
  const { data, error } = await createSupabaseAdminClient().rpc("steward_usage_record", {
    p_profile: profileId, p_session: r.sessionId, p_turn: r.turnId, p_at: r.at,
    p_status: r.status, p_steps: r.steps, p_tools: r.tools,
  });
  if (error) throw new Error(`could not record usage: ${error.message}`);
  return { recorded: data === true };
}
