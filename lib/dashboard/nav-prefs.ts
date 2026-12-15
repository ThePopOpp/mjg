import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cleanHiddenNav } from "@/components/layout/dashboard-nav";

// Sidebar pages a person chose to hide (Settings → Sidebar). Saved per account in
// user_preferences.dashboard_preferences.hidden_nav, next to the Overview layout,
// so it follows them to every device. Hiding only removes the link: the page still
// opens from search, links and its URL, and access rules are unchanged.

export async function getHiddenNav(userId: string): Promise<string[]> {
  const { data } = await createSupabaseAdminClient().from("user_preferences").select("dashboard_preferences").eq("user_id", userId).maybeSingle();
  return cleanHiddenNav((data?.dashboard_preferences as { hidden_nav?: unknown } | null)?.hidden_nav);
}

export async function saveHiddenNav(userId: string, raw: unknown): Promise<string[]> {
  const hidden = cleanHiddenNav(raw);
  const supabase = createSupabaseAdminClient();
  const { data: existing } = await supabase.from("user_preferences").select("id, dashboard_preferences").eq("user_id", userId).maybeSingle();
  const merged = { ...((existing?.dashboard_preferences as Record<string, unknown>) ?? {}), hidden_nav: hidden };
  const { error } = existing?.id
    ? await supabase.from("user_preferences").update({ dashboard_preferences: merged, updated_at: new Date().toISOString() }).eq("id", existing.id)
    : await supabase.from("user_preferences").insert({ user_id: userId, dashboard_preferences: merged });
  if (error) throw new Error(error.message);
  return hidden;
}
