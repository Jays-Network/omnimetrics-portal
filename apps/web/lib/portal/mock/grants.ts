import type { OrgAccess } from '@omnimetrics/types'
import type { Change, StoredGrant } from '../grant-logic'
import { seedFor } from './seed'

// MOCK grants store: in memory, per organisation, the same rows app_grants would hold. Vanishes on restart.
export { GrantRowSchema, GrantsSchema } from '../grant-logic'
export { isOrgAdmin as canManageGrants } from '../access-rule' // only org admins and the director change grants

/** Demo grants, by folder name so they follow the seed tree. "you" (the preview identity) deliberately has none. */
const SEED: Record<string, [userId: string, folder: string, access: 'view' | 'edit'][]> = {
  worldrisk: [['u-sam', 'Fleet Operations', 'edit'], ['u-maria', 'Fleet Operations', 'view'], ['u-lee', 'Safety and Compliance', 'view']],
  adars: [['u-ana', 'Asset Registry', 'edit'], ['u-tom', 'Asset Registry', 'view']],
}

function seed(slug: string): StoredGrant[] {
  const nodes = seedFor(slug)
  return (SEED[slug] ?? []).map(([userId, folder, access]) => ({ userId, access, nodeId: nodes.find((n) => n.parentId === null && n.name === folder)!.id }))
}

const g = globalThis as unknown as { __omniMockGrants?: Map<string, StoredGrant[]> }

export function mockGrants(c: Pick<OrgAccess, 'org'>): StoredGrant[] {
  const map = (g.__omniMockGrants ??= new Map())
  let rows = map.get(c.org.id)
  if (!rows) {
    rows = seed(c.org.slug)
    map.set(c.org.id, rows)
  }
  return rows
}

export function writeMockGrants(c: Pick<OrgAccess, 'org'>, changes: readonly Change[]): void {
  let rows = mockGrants(c)
  for (const x of changes) {
    rows = rows.filter((r) => r.userId !== x.userId || r.nodeId !== x.nodeId)
    if (x.to) rows.push({ userId: x.userId, nodeId: x.nodeId, access: x.to })
  }
  g.__omniMockGrants!.set(c.org.id, rows)
}

export const resetMockGrants = () => { g.__omniMockGrants = undefined }
