import type { ContentNode, DashboardView, GrantAccess, GrantRow } from '@omnimetrics/types'
import { appendVersion, emptyDash, normalizeSpec, parseSpec, restoreVersion, type DashSpec, type DashVersion } from '@/lib/builder/model'
import { canEditDashboard } from '@/lib/builder/settings'
import type { SaveInput, SaveResult } from '../mock/versions'
import type { Actor } from '../mock/admin' // type only
import { ADMINS_ONLY, grantRows, planTarget, wantedFromRows } from '../grant-logic'
import { pathOf, toClient } from '../tree'
import { atLeast, isOrgAdmin, loadTree, requireView, visibleNodes, type LoadedTree } from './access'
import { withOrg } from './context'
import { lockGrants, readGrants, readMembers, writeChanges } from './grant-store'
import type { OrgCtx } from './org'
import { isUuid, type Tx } from './tx'

type SetGrantsResult = { ok: true; grants: GrantRow[] } | { ok: false; code: 'forbidden' | 'not_found' | 'invalid'; error: string }

/** A live dashboard of this organisation that the user may see. */
const dashboardIn = (t: LoadedTree, nodeId: string): ContentNode | undefined =>
  visibleNodes(t).find((n) => n.id === nodeId && n.kind === 'dashboard')

/** Row lock on the node: version numbers are serialised per dashboard. */
async function lockNode(tx: Tx, ctx: OrgCtx, nodeId: string): Promise<void> {
  if (isUuid(nodeId)) await tx`SELECT id FROM app_content_nodes WHERE org_id = ${ctx.org.id} AND id = ${nodeId} FOR UPDATE`
}

/** Oldest first; with `only`, just that version. */
async function readVersions(tx: Tx, ctx: OrgCtx, nodeId: string, only: number | null = null): Promise<DashVersion[]> {
  const rows = await tx<{ version: number; created_at: Date; username: string | null; note: string | null; spec: unknown }[]>`
    SELECT v.version, v.created_at, u.username, v.note, v.spec
      FROM app_dashboard_versions v
      LEFT JOIN app_users u ON u.id = v.created_by
     WHERE v.org_id = ${ctx.org.id} AND v.node_id = ${nodeId}
       AND (${only}::int IS NULL OR v.version = ${only}::int)
     ORDER BY v.version`
  return rows.map((r) => ({ n: r.version, createdAt: r.created_at.toISOString(), author: r.username ?? 'system', note: r.note ?? '', spec: normalizeSpec(r.spec) }))
}

const latestSpec = (list: DashVersion[]): DashSpec => list[list.length - 1]?.spec ?? emptyDash()

/** Needs edit access on the node (Admin, or an edit grant), and a read-only dashboard refuses non-Admins even through the API. */
function requireEditable(t: LoadedTree, ctx: OrgCtx, nodeId: string, list: DashVersion[]): void {
  if (!atLeast(t, nodeId, 'edit') || !canEditDashboard(ctx, latestSpec(list).settings)) throw new Error('forbidden')
}

/** The admins' implicit access, plus each User's nearest grant (this dashboard, folders upwards, account-wide). */
const rowsFor = async (tx: Tx, ctx: OrgCtx, t: LoadedTree, nodeId: string): Promise<GrantRow[]> =>
  grantRows(ctx.org.name, toClient(t.stored), nodeId, await readMembers(tx, ctx), await readGrants(tx, ctx))

/** A dashboard of this organisation, or null (unknown, foreign, deleted or not granted: all the same). */
export async function get(ctx: OrgCtx, nodeId: string): Promise<DashboardView | null> {
  requireView(ctx)
  return withOrg(ctx, async (tx) => {
    const t = await loadTree(tx, ctx)
    const node = dashboardIn(t, nodeId)
    if (!node) return null
    const current = t.currentVersion.get(nodeId) ?? null
    const spec = latestSpec(await readVersions(tx, ctx, nodeId, current))
    let yourAccess: GrantAccess = isOrgAdmin(ctx) ? 'edit' : t.level.get(nodeId)!
    // Read-only dashboards: Users with an edit grant lose Edit (admins and the director keep it).
    if (yourAccess !== 'view' && !canEditDashboard(ctx, spec.settings)) yourAccess = 'view'
    return {
      node,
      path: pathOf(visibleNodes(t), nodeId),
      spec,
      grants: yourAccess === 'view' ? [] : await rowsFor(tx, ctx, t, nodeId),
      yourAccess,
    }
  })
}

/** History, oldest first. Throws 'forbidden' without edit access; null when there is no such dashboard. */
export async function versions(ctx: OrgCtx, nodeId: string): Promise<DashVersion[] | null> {
  requireView(ctx) // edit access is decided per node below (Admin, or an edit grant on it)
  return withOrg(ctx, async (tx) => {
    const t = await loadTree(tx, ctx)
    if (!dashboardIn(t, nodeId)) return null
    const list = await readVersions(tx, ctx, nodeId)
    requireEditable(t, ctx, nodeId, list)
    return list
  })
}

/**
 * Appends a version (a new spec, or a copy of an old one) and moves current_version, under the row lock.
 * created_by is always ctx's user; the `author` label of the interface is not trusted or stored.
 */
export async function saveVersion(ctx: OrgCtx, nodeId: string, input: SaveInput, author: string): Promise<SaveResult> {
  requireView(ctx) // edit access is decided per node below (Admin, or an edit grant on it)
  return withOrg(ctx, async (tx): Promise<SaveResult> => {
    await lockNode(tx, ctx, nodeId)
    const t = await loadTree(tx, ctx)
    if (!dashboardIn(t, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
    const list = await readVersions(tx, ctx, nodeId)
    requireEditable(t, ctx, nodeId, list)

    let next: DashVersion[] | null
    if ('restore' in input) {
      next = restoreVersion(list, input.restore, author, new Date())
      if (!next) return { ok: false, code: 'not_found', error: 'No such version' }
    } else {
      const parsed = parseSpec(input.spec)
      if (!parsed.ok) return { ok: false, code: 'invalid', error: 'The dashboard spec is not valid' }
      next = appendVersion(list, parsed.spec, author, input.note?.trim() || 'Saved', new Date())
    }
    const added = next[next.length - 1]!
    await tx`
      INSERT INTO app_dashboard_versions (org_id, node_id, version, spec, note, created_by)
      VALUES (${ctx.org.id}, ${nodeId}, ${added.n}, ${tx.json(added.spec as never)}, ${added.note}, ${ctx.userId})`
    await tx`
      UPDATE app_content_nodes SET current_version = ${added.n}, updated_at = now()
       WHERE org_id = ${ctx.org.id} AND id = ${nodeId}`
    return { ok: true, versions: await readVersions(tx, ctx, nodeId) }
  })
}

/** Needs edit access on the dashboard (Admin, or an edit grant on it or above it). Reading the list does not let a User change it. */
export async function grants(ctx: OrgCtx, nodeId: string): Promise<GrantRow[] | null> {
  requireView(ctx) // edit access is decided per node below (Admin, or an edit grant on it)
  return withOrg(ctx, async (tx) => {
    const t = await loadTree(tx, ctx)
    if (!dashboardIn(t, nodeId)) return null
    if (!atLeast(t, nodeId, 'edit')) throw new Error('forbidden')
    return rowsFor(tx, ctx, t, nodeId)
  })
}

/**
 * The older username-based form of ./grants setNode, for one dashboard: replaces its DIRECT grants. Same checks,
 * same lock, same audit rows.
 */
export async function setGrants(ctx: OrgCtx, nodeId: string, rows: GrantRow[], actor?: Actor): Promise<SetGrantsResult> {
  requireView(ctx)
  if (!isOrgAdmin(ctx)) return { ok: false, code: 'forbidden', error: ADMINS_ONLY }
  return withOrg(ctx, async (tx): Promise<SetGrantsResult> => {
    await lockGrants(tx, ctx)
    const t = await loadTree(tx, ctx)
    if (!dashboardIn(t, nodeId)) return { ok: false, code: 'not_found', error: 'Not found' }
    const members = await readMembers(tx, ctx)
    const wanted = wantedFromRows(await rowsFor(tx, ctx, t, nodeId), rows, members)
    if (!wanted.ok) return wanted
    const plan = planTarget(nodeId, members, await readGrants(tx, ctx), wanted.wanted)
    if (!plan.ok) return plan
    await writeChanges(tx, ctx, plan.changes, actor?.ip)
    return { ok: true, grants: await rowsFor(tx, ctx, t, nodeId) }
  })
}
