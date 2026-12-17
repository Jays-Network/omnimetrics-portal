import type { ContentNode, DashboardView, GrantAccess, GrantRow, OrgAccess } from '@omnimetrics/types'
import { normalizeSpec, type DashSpec } from '@/lib/builder/model'
import { canEditDashboard } from '@/lib/builder/settings'

/** `level` is the caller's effective access to the node; `rows` is the full access list. */
export function buildDashboardView(access: OrgAccess, node: ContentNode, path: ContentNode[], spec: DashSpec, level: GrantAccess, rows: GrantRow[]): DashboardView {
  let yourAccess = level
  // Read-only dashboards: Users with an edit grant lose Edit (admins and the director keep it).
  if (yourAccess === 'edit' && !canEditDashboard(access, normalizeSpec(spec).settings)) yourAccess = 'view'
  return {
    node,
    path,
    spec: normalizeSpec(spec),
    // The grant list is for people who can edit; others see only their own access.
    grants: yourAccess === 'view' ? [] : rows,
    yourAccess,
  }
}
