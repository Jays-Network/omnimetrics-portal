import type { GrantAccess, Role } from '@omnimetrics/types'
import { writeAudit } from '@/lib/audit'
import { grantAudit, type Change, type Member, type StoredGrant } from '../grant-logic'
import type { OrgCtx } from './org'
import type { Tx } from './tx'

// Storage of grants (not repository functions): used by ./grants and ./dashboards. The caller has already
// established that ctx may do what it is about to do.

/**
 * The per-account locks, before reading anything a grant change is decided on: memberships (the same key users.ts
 * takes, so nobody is promoted in between) and content (the key content.apply takes, so a node is not deleted in between).
 */
export async function lockGrants(tx: Tx, ctx: OrgCtx): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`app_memberships:${ctx.org.id}`}, 0))`
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('app_content_nodes:' || ${ctx.org.id}::text, 0))`
}

export async function readMembers(tx: Tx, ctx: OrgCtx): Promise<Member[]> {
  const rows = await tx<{ user_id: string; username: string; role: Role; active: boolean; is_platform_admin: boolean }[]>`
    SELECT m.user_id, u.username, m.role, (m.is_active AND u.is_active) AS active, u.is_platform_admin
      FROM app_memberships m
      JOIN app_users u ON u.id = m.user_id
     WHERE m.org_id = ${ctx.org.id}`
  return rows.map((r) => ({ userId: r.user_id, username: r.username, active: r.active, isAdmin: r.is_platform_admin || r.role === 'admin' }))
}

export async function readGrants(tx: Tx, ctx: OrgCtx): Promise<StoredGrant[]> {
  const rows = await tx<{ user_id: string; node_id: string | null; access: GrantAccess }[]>`
    SELECT user_id, node_id, access FROM app_grants WHERE org_id = ${ctx.org.id}`
  return rows.map((r) => ({ userId: r.user_id, nodeId: r.node_id, access: r.access }))
}

/** Writes the planned changes, one audit row each, in the caller's transaction. */
export async function writeChanges(tx: Tx, ctx: OrgCtx, changes: readonly Change[], ip: string | null | undefined): Promise<void> {
  for (const c of changes) {
    if (c.from !== null) {
      await tx`DELETE FROM app_grants WHERE org_id = ${ctx.org.id} AND user_id = ${c.userId} AND node_id IS NOT DISTINCT FROM ${c.nodeId}::uuid`
    }
    if (c.to !== null) {
      await tx`
        INSERT INTO app_grants (org_id, user_id, node_id, access, created_by)
        VALUES (${ctx.org.id}, ${c.userId}, ${c.nodeId}, ${c.to}, ${ctx.userId})`
    }
    await writeAudit({ ctx, ...grantAudit(c), ip }, tx)
  }
}
