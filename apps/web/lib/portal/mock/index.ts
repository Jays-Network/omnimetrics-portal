import { capabilitiesFor, type OrgAccess } from '@omnimetrics/types'
import type { Portal, PortalIdentity, OrgSummary } from '../types'
import { applyOp, pathOf, toClient, type StoredNode } from '../tree'
import { mockStore, setMockStore } from './content'
import { buildDashboardView } from './dashboard'
import { mockVersions, saveMockVersion } from './versions'
import { mockGrants } from './grants'
import { mockAccess, mockMembers, mockTree, writeMockChanges } from './access'
import { atLeast, checkGrants, isOrgAdmin, visibleNodes } from '../access-rule'
import { ADMINS_ONLY, grantRows, planTarget, wantedFromRows } from '../grant-logic'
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

/** A read-only dashboard refuses Users even if they call the API directly; admins and the director can still change it. */
function requireEditable(ctx: OrgAccess, list: DashVersion[]) {
  if (!canEditDashboard(ctx, normalizeSpec(list[list.length - 1]!.spec).settings)) throw new Error('forbidden')
}

/** A live dashboard of this organisation that this person may see. */
const dashboardIn = (ctx: OrgAccess, nodeId: string) => visibleNodes(mockTree(ctx)).find((n) => n.id === nodeId && n.kind === 'dashboard')

const rowsFor = (ctx: OrgAccess, nodeId: string) => grantRows(ctx.org.name, toClient(mockStore(ctx)), nodeId, mockMembers(ctx), mockGrants(ctx))

/** Edit comes from being an Admin, or from an edit grant on the node or above it (pg requireEditable). */
function requireEdit(ctx: OrgAccess, nodeId: string) {
  if (!atLeast(mockTree(ctx), nodeId, 'edit')) throw new Error('forbidden')
}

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
  access: mockAccess,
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
      return visibleNodes(mockTree(ctx), ctx)
    },
    async apply(ctx, op) {
      requireView(ctx)
      const denied = checkGrants(mockTree(ctx), ctx, op)
      if (denied) return denied
      const out: { stored?: StoredNode[] } = {}
      const result = applyOp(mockStore(ctx), ctx, op, out)
      if (!result.ok || !out.stored) return result
      setMockStore(ctx, out.stored)
      return { ...result, nodes: visibleNodes(mockTree(ctx), ctx) }
    },
  },
  dashboards: {
    async get(ctx, nodeId) {
      requireView(ctx)
      const node = dashboardIn(ctx, nodeId)
      if (!node) return null
      const t = mockTree(ctx)
      const versions = mockVersions(ctx, nodeId)
      return buildDashboardView(ctx, node, pathOf(visibleNodes(t), nodeId), versions[versions.length - 1]!.spec, t.level.get(nodeId)!, rowsFor(ctx, nodeId))
    },
    async versions(ctx, nodeId) {
      requireView(ctx)
      if (!dashboardIn(ctx, nodeId)) return null
      requireEdit(ctx, nodeId)
      const list = mockVersions(ctx, nodeId)
      requireEditable(ctx, list)
      return list
    },
    async grants(ctx, nodeId) {
      requireView(ctx)
      if (!dashboardIn(ctx, nodeId)) return null
      requireEdit(ctx, nodeId)
      return rowsFor(ctx, nodeId)
    },
    async setGrants(ctx, nodeId, rows, actor) {
      requireView(ctx)
      if (!isOrgAdmin(ctx)) return { ok: false, code: 'forbidden', error: ADMINS_ONLY }
      if (!dashboardIn(ctx, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
      const members = mockMembers(ctx)
      const wanted = wantedFromRows(rowsFor(ctx, nodeId), rows, members)
      if (!wanted.ok) return wanted
      const plan = planTarget(nodeId, members, mockGrants(ctx), wanted.wanted)
      if (!plan.ok) return plan
      writeMockChanges(ctx, actor, plan.changes)
      return { ok: true, grants: rowsFor(ctx, nodeId) }
    },
    async saveVersion(ctx, nodeId, input, author) {
      requireView(ctx)
      if (!dashboardIn(ctx, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
      requireEdit(ctx, nodeId)
      requireEditable(ctx, mockVersions(ctx, nodeId))
      return saveMockVersion(ctx, nodeId, input, author)
    },
  },
}
