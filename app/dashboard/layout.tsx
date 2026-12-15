import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { ReviewFab } from "@/components/cms/review/review-fab";
import { PersonalNotifications } from "@/components/layout/personal-notifications";
import { createAdminActionToken } from "@/lib/auth/action-token";
import { getCurrentProfile } from "@/lib/auth/server";
import { getHiddenNav } from "@/lib/dashboard/nav-prefs";
import { ROLES, canAccessPortal } from "@/lib/rbac/roles";
import { PERMISSIONS, can } from "@/lib/rbac/permissions";
import { AnalyticsStaffFlag } from "@/components/analytics/site-analytics";

export default async function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const profile = await getCurrentProfile();

  if (!profile) {
    redirect("/login?next=/dashboard");
  }

  // Admit active dashboard roles AND active participants (who get a scoped, sidebar
  // dashboard with their own nav — see participantNav + ParticipantDashboard). Per-page
  // guards still restrict admin surfaces by permission.
  if (!(profile.status === "active" && canAccessPortal(profile.role))) {
    redirect("/access-restricted");
  }

  const isSuperAdmin = profile.role === ROLES.SUPER_ADMIN;
  // A failed lookup just shows the full sidebar.
  const hiddenNav = await getHiddenNav(profile.id).catch(() => []);
  return (
    <DashboardShell actionToken={createAdminActionToken(profile)} profile={profile} hiddenNav={hiddenNav}>
      <PersonalNotifications />
      {/* Staff browsing the public site shouldn't inflate the visitor numbers. */}
      {can(profile.role, PERMISSIONS.VIEW_REPORTS) && <AnalyticsStaffFlag />}
      {children}
      {isSuperAdmin && (
        <ReviewFab me={{ email: (profile.email ?? "").toLowerCase(), name: [profile.firstName, profile.lastName].filter(Boolean).join(" ") || profile.email }} />
      )}
    </DashboardShell>
  );
}
