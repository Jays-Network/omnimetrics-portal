import type { Role } from './auth'

/** An organisation (tenant). Never called "client" or "project" (docs/PLAN_BUILDER.md section 0). */
export interface Org {
  id: string
  slug: string
  name: string
  status: 'active' | 'suspended'
}

/**
 * What the portal lets a user do inside one organisation. Presentation hint for
 * the shell; the server re-checks on every page and route (never trust the UI).
 * `terminal.run` is director (platform admin) only (R7). `datasets.manage` is held by organisation admins (their own
 * organisation) and the director: they choose which tables and columns of a connection people can build on.
 */
export type Capability =
  | 'dashboards.view'
  | 'dashboards.edit'
  | 'dashboards.delete'
  | 'integrations.manage'
  | 'admin.view'
  | 'settings.view'
  | 'settings.org'
  | 'orgs.manage'
  | 'hosts.manage'
  | 'settings.system'
  | 'terminal.run'
  | 'datasets.manage'

/**
 * `dashboards.edit` and `dashboards.delete` are held by Admins ONLY and no gate treats their absence as "cannot edit":
 * a User may edit a node (and what is below it) through an "as Admin" (edit) grant on it, decided per node on the
 * server (pg/access.ts loadTree). Nothing else comes from a grant.
 */
const ORG_ADMIN: readonly Capability[] = [
  'dashboards.view',
  'dashboards.edit',
  'dashboards.delete',
  'integrations.manage',
  'admin.view',
  'settings.view',
  'settings.org',
  'datasets.manage',
]
const USER: readonly Capability[] = ['dashboards.view', 'settings.view']

/** Pure role to capability map. Platform admin = every org capability plus orgs.manage and terminal.run. */
export function capabilitiesFor(role: Role, isPlatform: boolean): Capability[] {
  if (isPlatform) return [...ORG_ADMIN, 'orgs.manage', 'hosts.manage', 'settings.system', 'terminal.run']
  if (role === 'admin') return [...ORG_ADMIN]
  return [...USER]
}

/** Client-safe view of one organisation the signed-in user may enter. */
export interface OrgAccess {
  org: Org
  /** Role inside this organisation. */
  role: Role
  /** The director: sees every organisation. */
  isPlatform: boolean
  capabilities: Capability[]
}
