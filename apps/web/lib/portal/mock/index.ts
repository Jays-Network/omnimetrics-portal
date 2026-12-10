import { capabilitiesFor, type OrgAccess } from '@omnimetrics/types'
import type { Portal, PortalIdentity, OrgSummary } from '../types'
import { applyOp, pathOf, toClient, type StoredNode } from '../tree'
import { mockStore, setMockStore } from './content'
import { buildDashboardView } from './dashboard'
import { mockVersions, saveMockVersion } from './versions'
import { canManageGrants, storeGrants, storedGrants } from './grants'
import { grantsFor } from './dashboard'
import { canEditDashboard } from '@/lib/builder/settings'
import { normalizeSpec, type DashVersion } from '@/lib/builder/model'

import * as admin from './admin'
import { mockDatasets } from '@/lib/datasets/mock'

// MOCK DATA: development only (see ../index.ts). Obviously fake, deterministic.
/** `archived` is closed, like `suspended`. */
const closed = (s: 'active' | 'suspended' | 'archived'): 'active' | 'suspended' => (s === 'active' ? 'active' : 'suspended')
const orgSummaries = (): OrgSummary[] => admin.listOrgs().map((o) => {
  const p = admin.organisations.list({ org: { ...o, status: closed(o.status) }, role: 'admin', isPlatform: true, capabilities: capabilitiesFor('admin', true) })
  const found = p.ok ? p.orgs.find((x) => x.id === o.id) : undefined
  return found ? { ...found, status: closed(found.status) } : { id: o.id, slug: o.slug, name: o.name, status: closed(o.status), memberCount: 0, integrationCount: 0, dashboardCount: 0 }
})

/**
 * Mock memberships are keyed to the REAL signed-in user (auth is never
 * bypassed): the signed-in user acts as the director in both organisations
 * (the dev preview cookie lowers that to Admin or User); only a test or dev identity
 * marked `mockRole: 'user'` gets WorldRisk as a plain User. Unknown = no access.
 */
function accessFor(who: PortalIdentity): OrgAccess[] {
  if (who.mockRole !== 'user') {
    return orgSummaries().map((o) => ({
      org: { id: o.id, slug: o.slug, name: o.name, status: o.status },
      role: 'admin',
      isPlatform: true,
      capabilities: capabilitiesFor('admin', true),
    }))
  }
  const wr = orgSummaries()[0]!
  if (wr.status === 'suspended') return [] // a suspended organisation is closed to everyone but the director
  return [
    {
      org: { id: wr.id, slug: wr.slug, name: wr.name, status: wr.status },
      role: 'user',
      isPlatform: false,
      capabilities: capabilitiesFor('user', false),
    },
  ]
}

/** The mock has no per-node grants, so only Admins and the director edit (a real User needs an edit grant: pg only). */
function requireEdit(ctx: OrgAccess) {
  if (!isMockAdmin(ctx)) throw new Error('forbidden')
}
const isMockAdmin = (ctx: Pick<OrgAccess, 'role' | 'isPlatform'>) => ctx.isPlatform || ctx.role === 'admin'

/** A read-only dashboard refuses Users even if they call the API directly; admins and the director can still change it. */
function requireEditable(ctx: OrgAccess, list: DashVersion[]) {
  if (!canEditDashboard(ctx, normalizeSpec(list[list.length - 1]!.spec).settings)) throw new Error('forbidden')
}

const isDashboard = (ctx: OrgAccess, nodeId: string) => toClient(mockStore(ctx)).some((n) => n.id === nodeId && n.kind === 'dashboard')

function requireView(ctx: OrgAccess) {
  if (!ctx.capabilities.includes('dashboards.view')) throw new Error('forbidden')
}

export const mockPortal: Portal = {
  mode: 'mock',
  orgs: {
    async listAccessible(who) {
      return accessFor(who)
    },
    async listAll() {
      return orgSummaries()
    },
  },
  integrations: admin.integrations,
  organisations: admin.organisations,
  users: admin.users,
  accounts: admin.accounts,
  account: admin.account,
  settings: admin.settings,
  datasets: mockDatasets,
  content: {
    async tree(ctx) {
      requireView(ctx)
      return toClient(mockStore(ctx))
    },
    async apply(ctx, op) {
      requireView(ctx)
      // No per-node grants in the mock: every write is Admin-only (the pg portal checks Admin or an edit grant per node).
      if (!isMockAdmin(ctx)) return { ok: false, code: 'forbidden', error: 'You do not have permission to edit dashboards here.' }
      const out: { stored?: StoredNode[] } = {}
      const result = applyOp(mockStore(ctx), ctx, op, out)
      if (result.ok && out.stored) setMockStore(ctx, out.stored)
      return result
    },
  },
  dashboards: {
    async get(ctx, nodeId) {
      requireView(ctx)
      const nodes = toClient(mockStore(ctx))
      const node = nodes.find((n) => n.id === nodeId)
      if (!node || node.kind !== 'dashboard') return null
      const versions = mockVersions(ctx, nodeId)
      return buildDashboardView(ctx, node, pathOf(nodes, nodeId), versions[versions.length - 1]!.spec)
    },
    async versions(ctx, nodeId) {
      requireEdit(ctx)
      if (!isDashboard(ctx, nodeId)) return null
      const list = mockVersions(ctx, nodeId)
      requireEditable(ctx, list)
      return list
    },
    async grants(ctx, nodeId) {
      requireEdit(ctx)
      const node = toClient(mockStore(ctx)).find((n) => n.id === nodeId && n.kind === 'dashboard')
      return node ? (storedGrants(ctx, nodeId) ?? grantsFor(node, ctx.org.name)) : null
    },
    async setGrants(ctx, nodeId, rows) {
      requireView(ctx)
      if (!canManageGrants(ctx)) return { ok: false, code: 'forbidden', error: 'Only an organisation admin changes who has access.' }
      if (!isDashboard(ctx, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
      storeGrants(ctx, nodeId, rows)
      return { ok: true, grants: rows }
    },
    async saveVersion(ctx, nodeId, input, author) {
      requireEdit(ctx)
      if (!isDashboard(ctx, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
      requireEditable(ctx, mockVersions(ctx, nodeId))
      return saveMockVersion(ctx, nodeId, input, author)
    },
  },
}
