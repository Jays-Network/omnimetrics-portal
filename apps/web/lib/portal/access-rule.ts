import type { ContentNode, ContentOp, ContentResult, GrantAccess, OrgAccess } from '@omnimetrics/types'
import { descendantIds, toClient, type StoredNode } from './tree'

// THE access rule (docs/PLAN_ACCOUNTS.md section D). Pure: no database, no store. The pg portal and the mock both
// use it, so they cannot disagree about who sees or edits what.
//  - Admins of the account and the developer: edit everything, no grant rows needed;
//  - Users: default deny; the NEAREST grant wins (node, then folders upwards, then the account-wide grant) and its
//    level is taken as stored. A nearer "view" narrows a broader "edit".

export const RANK: Record<GrantAccess, number> = { view: 1, edit: 2 }

export type AccessActor = Pick<OrgAccess, 'role' | 'isPlatform'>
export const isOrgAdmin = (a: AccessActor) => a.isPlatform || a.role === 'admin'

/** One person's grant. `nodeId` null = the whole account. */
export interface Grant {
  nodeId: string | null
  access: GrantAccess
}

/** `id` first, then its folders upwards. Stops on a loop. */
export function chainOf(parentOf: ReadonlyMap<string, string | null>, id: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  let cur: string | null = id
  while (cur !== null && parentOf.has(cur) && !seen.has(cur)) {
    seen.add(cur)
    out.push(cur)
    cur = parentOf.get(cur) ?? null
  }
  return out
}

/** The grant that applies to a chain: the closest one on it, else the account-wide one. */
export function nearestGrant(chain: readonly string[], own: ReadonlyMap<string | null, GrantAccess>): { from: string | null; access: GrantAccess } | undefined {
  for (const id of chain) {
    const access = own.get(id)
    if (access) return { from: id, access }
  }
  const access = own.get(null)
  return access ? { from: null, access } : undefined
}

export interface AccessTree {
  /** Every node of the account. `deletedBatch` is set on deleted nodes AND on everything below them. */
  stored: StoredNode[]
  /** Effective access of this person per node id (deleted nodes included); absent = none. */
  level: Map<string, GrantAccess>
  /** Live nodes the person may see: those with access, plus the folders leading to them. */
  visible: Set<string>
}

/** `grants` are THIS person's grants in THIS account; they are ignored for Admins. */
export function computeAccess(stored: StoredNode[], actor: AccessActor, grants: readonly Grant[]): AccessTree {
  const parentOf = new Map(stored.map((n) => [n.id, n.parentId]))
  const level = new Map<string, GrantAccess>()
  if (isOrgAdmin(actor)) {
    for (const n of stored) level.set(n.id, 'edit')
  } else {
    const own = new Map(grants.map((g) => [g.nodeId, g.access]))
    for (const n of stored) {
      const found = nearestGrant(chainOf(parentOf, n.id), own)
      if (found) level.set(n.id, found.access)
    }
  }
  const visible = new Set<string>()
  for (const n of toClient(stored)) {
    if (!level.has(n.id)) continue
    for (const id of chainOf(parentOf, n.id)) visible.add(id)
  }
  return { stored, level, visible }
}

export const atLeast = (t: AccessTree, id: string, need: GrantAccess): boolean => {
  const have = t.level.get(id)
  return !!have && RANK[have] >= RANK[need]
}

/** `canEdit` is added only for non-Admins holding an edit grant (Admins are implicit; see ContentNode.canEdit). */
export const visibleNodes = (t: AccessTree, actor?: AccessActor): ContentNode[] =>
  toClient(t.stored)
    .filter((n) => t.visible.has(n.id))
    .map((n) => (actor && !isOrgAdmin(actor) && atLeast(t, n.id, 'edit') ? { ...n, canEdit: true } : n))

/**
 * Per-node grant checks on top of the shared tree rules (applyOp). An item the person cannot see is reported exactly
 * like one that does not exist (the same text applyOp uses). Returns null when applyOp may decide.
 */
export function checkGrants(t: AccessTree, actor: AccessActor, op: ContentOp): ContentResult | null {
  const missing = (error: string): ContentResult => ({ ok: false, code: 'not_found', error })
  const forbidden = (error: string): ContentResult => ({ ok: false, code: 'forbidden', error })
  // Edit comes from being an Admin, or from an edit grant on the node (and what is below it): nothing else.
  const needsGrant = !isOrgAdmin(actor)
  const canEdit = (id: string) => atLeast(t, id, 'edit')

  switch (op.op) {
    case 'create':
      if (op.parentId === null) return null // applyOp: only an Admin creates top-level folders
      if (!t.visible.has(op.parentId)) return missing('That folder no longer exists.')
      return needsGrant && !canEdit(op.parentId) ? forbidden('You do not have permission to edit dashboards here.') : null
    case 'rename':
      if (!t.visible.has(op.id)) return missing('That item no longer exists.')
      return needsGrant && !canEdit(op.id) ? forbidden('You do not have permission to rename this item.') : null
    case 'move':
      if (!t.visible.has(op.id)) return missing('That item no longer exists.')
      if (op.parentId !== null && !t.visible.has(op.parentId)) return { ok: false, code: 'invalid', error: 'Target folder not found.' }
      return needsGrant && (!canEdit(op.id) || (op.parentId !== null && !canEdit(op.parentId))) ? forbidden('You do not have permission to move this item.') : null
    case 'delete': {
      if (!t.visible.has(op.id)) return missing('That item no longer exists.')
      // Deleting a folder takes its contents with it, so a narrower grant further down blocks the delete.
      const all = [op.id, ...descendantIds(toClient(t.stored), op.id)]
      return needsGrant && !all.every(canEdit) ? forbidden('You do not have permission to delete this item.') : null
    }
    case 'restore': {
      // The root of the deleted batch: the one whose folder is not part of the same delete.
      const batch = t.stored.filter((n) => n.deletedBatch === op.batchId)
      const inBatch = new Set(batch.map((n) => n.id))
      const root = batch.find((n) => n.parentId === null || !inBatch.has(n.parentId))
      if (!root) return null // applyOp: "Nothing to restore."
      if (!t.level.has(root.id)) return missing('Nothing to restore.')
      return needsGrant && !canEdit(root.id) ? forbidden('You do not have permission to restore this item.') : null
    }
  }
}
