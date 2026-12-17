import type { ReactNode } from "react";
import { requirePagePermission } from "@/lib/rbac/guard";
import { PERMISSIONS } from "@/lib/rbac/permissions";

// Access guard for /dashboard/automations (the Automation Canvas). Super-Admin only;
// the /api/admin/automations routes check requireSuperAdmin independently.
export default async function GuardLayout({ children }: { children: ReactNode }) {
  await requirePagePermission(PERMISSIONS.MANAGE_AUTOMATIONS, "/dashboard/automations");
  return <>{children}</>;
}
