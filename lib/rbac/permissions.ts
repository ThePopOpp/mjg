import { ROLES, normalizeAppRole, type AppRole } from "./roles";

export const PERMISSIONS = {
  VIEW_DASHBOARD: "view_dashboard",
  MANAGE_USERS: "manage_users",
  MANAGE_PARTICIPANTS: "manage_participants",
  MANAGE_SURVEYS: "manage_surveys",
  REVIEW_CONTENT: "review_content",
  VIEW_REPORTS: "view_reports",
  MANAGE_SETTINGS: "manage_settings",
  // Admin + Super-Admin. Build & send Experiences (the admin-driven program builder).
  MANAGE_EXPERIENCES: "manage_experiences",
  // Super-Admin-only. Not granted to any other role below, so can(role, MANAGE_CMS)
  // is true ONLY for super_admin (via the super-admin shortcut in can()).
  MANAGE_CMS: "manage_cms",
  // Super-Admin-only (same pattern as MANAGE_CMS): the Workspace module.
  MANAGE_WORKSPACE: "manage_workspace",
  // Super-Admin-only (same pattern as MANAGE_CMS): the Stripe section — coupons
  // now, products, orders and reporting as it grows.
  MANAGE_STRIPE: "manage_stripe",
  // Super-Admin-only (same pattern as MANAGE_CMS): the Automation Canvas.
  MANAGE_AUTOMATIONS: "manage_automations",
  // Super-Admin-only (same pattern as MANAGE_CMS): the Claude connector (MCP) —
  // its on/off switch, connections, agent tokens and approvals.
  MANAGE_CONNECTOR: "manage_connector",
  // Super-Admin-only (same pattern as MANAGE_CMS): churches, church admins and their applications.
  MANAGE_CHURCHES: "manage_churches",
  // Super-Admin-only (same pattern as MANAGE_CMS): the ForgedLife integration — access
  // requests, churches and groups sent from theforged.life, its event log and switches.
  MANAGE_FORGEDLIFE: "manage_forgedlife",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_PERMISSIONS: Record<AppRole, Permission[]> = {
  [ROLES.SUPER_ADMIN]: Object.values(PERMISSIONS),
  [ROLES.ADMIN]: [
    PERMISSIONS.VIEW_DASHBOARD,
    PERMISSIONS.MANAGE_USERS,
    PERMISSIONS.MANAGE_PARTICIPANTS,
    PERMISSIONS.MANAGE_SURVEYS,
    PERMISSIONS.REVIEW_CONTENT,
    PERMISSIONS.VIEW_REPORTS,
    PERMISSIONS.MANAGE_SETTINGS,
    PERMISSIONS.MANAGE_EXPERIENCES,
  ],
  [ROLES.TEAM_MEMBER]: [
    PERMISSIONS.VIEW_DASHBOARD,
    PERMISSIONS.MANAGE_PARTICIPANTS,
    PERMISSIONS.VIEW_REPORTS,
  ],
  // Facilitators log into the dashboard but do not build Experiences; they are
  // assigned to programs and (in a later phase) get a dedicated portal.
  [ROLES.FACILITATOR]: [
    PERMISSIONS.VIEW_DASHBOARD,
  ],
  [ROLES.CONTENT_REVIEWER]: [
    PERMISSIONS.VIEW_DASHBOARD,
    PERMISSIONS.REVIEW_CONTENT,
    PERMISSIONS.VIEW_REPORTS,
  ],
  [ROLES.PASTOR_ELDER_REVIEWER]: [
    PERMISSIONS.VIEW_DASHBOARD,
    PERMISSIONS.REVIEW_CONTENT,
  ],
  // Church admins review facilitator applications for their own church (/dashboard/church).
  [ROLES.CHURCH_ADMIN]: [
    PERMISSIONS.VIEW_DASHBOARD,
  ],
  [ROLES.PARTICIPANT]: [
    PERMISSIONS.VIEW_DASHBOARD,
  ],
};

export function can(role: string | null | undefined, permission: Permission) {
  const normalizedRole = normalizeAppRole(role);
  if (!normalizedRole) return false;
  if (normalizedRole === ROLES.SUPER_ADMIN) return true;
  return ROLE_PERMISSIONS[normalizedRole]?.includes(permission) ?? false;
}
