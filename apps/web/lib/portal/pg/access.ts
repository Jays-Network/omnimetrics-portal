import { capabilitiesFor, type ContentNode, type GrantAccess, type OrgAccess, type Role } from '@omnimetrics/types'
import { computeAccess, isOrgAdmin, type AccessTree } from '../access-rule'
import type { StoredNode } from '../tree'
import type { OrgCtx } from './org'
import type { Tx } from './tx'

// Shared helpers of the pg repositories (not repository functions themselves).

export interface OrgRow { id: string; slug: string; name: string }

/** Same role -> capability mapping as the mock (capabilitiesFor). Only active organisations get here. */
export function toAccess(org: OrgRow, role: Role, isPlatform: boolean): OrgAccess {
  return { org: { id: org.id, slug: org.slug, name: org.name, status: 'active' }, role, isPlatform, capabilities: capabilitiesFor(role, isPlatform) }
}

export { RANK, atLeast, isOrgAdmin, visibleNodes } from '../access-rule'

export interface LoadedTree extends AccessTree {
  currentVersion: Map<string, number | null>
}

interface NodeRow {
  id: string
  parent_id: string | null
  kind: ContentNode['kind']
  name: string
  position: number
  current_version: number | null
  stamp: string | null
}

/** Loads the tree and this person's grants; the rule itself is ../access-rule (shared with the mock). */
export async function loadTree(tx: Tx, ctx: OrgCtx): Promise<LoadedTree> {
  const rows = await tx<NodeRow[]>`
    SELECT id, parent_id, kind, name, position, current_version,
           (extract(epoch FROM deleted_at) * 1000000)::bigint::text AS stamp
      FROM app_content_nodes
     WHERE org_id = ${ctx.org.id}`
  const byId = new Map(rows.map((r) => [r.id, r]))

  const batches = new Map<string, string | undefined>()
  const batchOf = (r: NodeRow): string | undefined => {
    if (!batches.has(r.id)) {
      const parent = r.parent_id ? byId.get(r.parent_id) : undefined
      // The batch id names the delete: node plus its timestamp, so a stale undo cannot restore a later delete.
      batches.set(r.id, r.stamp ? `${r.id}~${r.stamp}` : parent ? batchOf(parent) : undefined)
    }
    return batches.get(r.id)
  }

  const stored: StoredNode[] = rows.map((r) => {
    const batch = batchOf(r)
    return { id: r.id, parentId: r.parent_id, kind: r.kind, name: r.name, position: r.position, ...(batch ? { deletedBatch: batch } : {}) }
  })

  const grants = isOrgAdmin(ctx)
    ? []
    : await tx<{ node_id: string | null; access: GrantAccess }[]>`
        SELECT node_id, access FROM app_grants WHERE org_id = ${ctx.org.id} AND user_id = ${ctx.userId}`

  return {
    ...computeAccess(stored, ctx, grants.map((g) => ({ nodeId: g.node_id, access: g.access }))),
    currentVersion: new Map(rows.map((r) => [r.id, r.current_version])),
  }
}

export function requireView(ctx: OrgAccess): void {
  if (!ctx.capabilities.includes('dashboards.view')) throw new Error('forbidden')
}
