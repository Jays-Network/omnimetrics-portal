import type { ContentNode, GrantAccess, GrantRow, NodeKind } from '@omnimetrics/types'
import { z } from 'zod'
import { RANK, chainOf, nearestGrant } from './access-rule'
import { pathOf } from './tree'

// Everything about SHOWING and CHANGING grants that does not touch storage. pg and the mock load the rows, call
// these, and write the returned changes. Grants are to one member (a User) of the account; DECISIONS Y1 to Y5.

export const NOT_MEMBER = 'Every grant must name a member of this organisation.'
export const ADMIN_HAS_ALL = 'An Admin of this account already has everything. Grants are only for Users.'
export const PERSON_TWICE = 'Each person can be listed only once.'
export const ITEM_TWICE = 'Each item can be listed only once.'
export const ADMINS_ONLY = 'Only an organisation admin changes who has access.'
export const ONLY_DIRECT = 'Only direct user grants can be added or changed here.'
export const ACCOUNT_SOURCE = 'Everything in this account'
export const DIRECT = 'Direct grant'

const AccessLevel = z.enum(['view', 'edit'])
const Id = z.string().min(1).max(64)
const MAX = 1000

/** PUT for one folder, one dashboard or the whole account: the complete direct list. */
export const TargetGrantsSchema = z.object({ grants: z.array(z.object({ userId: Id, access: AccessLevel }).strict()).max(MAX) }).strict()
/** PUT for one person: their account-wide level and the complete list of their direct grants. */
export const PersonGrantsSchema = z.object({ account: AccessLevel.nullable(), grants: z.array(z.object({ nodeId: Id, access: AccessLevel }).strict()).max(MAX) }).strict()
export type TargetGrantsInput = z.infer<typeof TargetGrantsSchema>
export type PersonGrantsInput = z.infer<typeof PersonGrantsSchema>

/** The row shape of the older dashboards/[nodeId]/grants URL. */
export const GrantRowSchema = z.object({
  principal: z.string().trim().min(1).max(128), // role rows carry the organisation name (up to 120)
  kind: z.enum(['role', 'user', 'group']),
  access: AccessLevel,
  via: z.string().max(60).default(DIRECT),
}).strict()
export const GrantsSchema = z.array(GrantRowSchema).max(100)

export interface Member {
  userId: string
  username: string
  /** Membership AND login active. A suspended member may hold grants; they apply again on reactivation. */
  active: boolean
  /** Admin of the account, or the developer: everything, so grant rows are neither stored nor shown. */
  isAdmin: boolean
}
export interface StoredGrant {
  userId: string
  nodeId: string | null
  access: GrantAccess
}
export interface Change {
  nodeId: string | null
  userId: string
  from: GrantAccess | null
  to: GrantAccess | null
}

export interface PersonRef { userId: string; username: string; active: boolean }
export interface ItemRef { nodeId: string; kind: NodeKind; path: string }

/** Access to one folder or dashboard, or (nodeId null) the whole account. */
export interface TargetAccessView {
  orgName: string
  target: { nodeId: string | null; kind: NodeKind | 'account'; name: string }
  canManage: boolean
  direct: (PersonRef & { access: GrantAccess })[]
  /** People whose nearest grant sits above this item. Read-only here. */
  inherited: (PersonRef & { access: GrantAccess; source: string })[]
  /** Who can be added. Empty unless canManage. */
  members: PersonRef[]
}

export interface PersonAccessView extends PersonRef {
  orgName: string
  isAdmin: boolean
  account: GrantAccess | null
  grants: (ItemRef & { access: GrantAccess })[]
  /** Every live folder and dashboard, to add from. Empty for an Admin. */
  nodes: ItemRef[]
}

const ref = (m: Member): PersonRef => ({ userId: m.userId, username: m.username, active: m.active })
const byName = (a: { username: string }, b: { username: string }) => a.username.localeCompare(b.username)

/** Each User's grant that applies to `nodeId` (null = the account itself). */
function applying(nodes: readonly ContentNode[], nodeId: string | null, members: readonly Member[], grants: readonly StoredGrant[]) {
  const chain = nodeId === null ? [] : chainOf(new Map(nodes.map((n) => [n.id, n.parentId])), nodeId)
  return members
    .filter((m) => !m.isAdmin)
    .flatMap((member) => {
      const own = new Map(grants.filter((g) => g.userId === member.userId).map((g) => [g.nodeId, g.access]))
      const found = nearestGrant(chain, own)
      return found ? [{ member, ...found }] : []
    })
}

/** `nodes` are the LIVE nodes of the account; `nodeId` must be one of them, or null. */
export function targetAccessView(orgName: string, nodes: readonly ContentNode[], nodeId: string | null, members: readonly Member[], grants: readonly StoredGrant[], canManage: boolean): TargetAccessView {
  const node = nodeId === null ? undefined : nodes.find((n) => n.id === nodeId)
  const all = applying(nodes, nodeId, members, grants)
  return {
    orgName,
    target: { nodeId, kind: node?.kind ?? 'account', name: node?.name ?? orgName },
    canManage,
    direct: all.filter((g) => g.from === nodeId).map((g) => ({ ...ref(g.member), access: g.access })).sort(byName),
    inherited: all
      .filter((g) => g.from !== nodeId)
      .map((g) => ({ ...ref(g.member), access: g.access, source: g.from === null ? ACCOUNT_SOURCE : `Folder: ${nodes.find((n) => n.id === g.from)?.name ?? ''}` }))
      .sort(byName),
    members: canManage ? members.filter((m) => !m.isAdmin).map(ref).sort(byName) : [],
  }
}

const itemsOf = (nodes: readonly ContentNode[]): ItemRef[] =>
  nodes
    .map((n) => ({ nodeId: n.id, kind: n.kind, path: pathOf(nodes, n.id).map((p) => p.name).join(' / ') }))
    .sort((a, b) => a.path.localeCompare(b.path))

export function personAccessView(orgName: string, nodes: readonly ContentNode[], member: Member, grants: readonly StoredGrant[]): PersonAccessView {
  const own = new Map(member.isAdmin ? [] : grants.filter((g) => g.userId === member.userId).map((g) => [g.nodeId, g.access]))
  const items = itemsOf(nodes)
  return {
    ...ref(member),
    orgName,
    isAdmin: member.isAdmin,
    account: own.get(null) ?? null,
    grants: items.flatMap((i) => (own.has(i.nodeId) ? [{ ...i, access: own.get(i.nodeId)! }] : [])),
    nodes: member.isAdmin ? [] : items,
  }
}

/** The rows of the older GrantRow shape: the Admins (derived, display only) plus each User's applying grant. */
export function grantRows(orgName: string, nodes: readonly ContentNode[], nodeId: string, members: readonly Member[], grants: readonly StoredGrant[]): GrantRow[] {
  const rows: GrantRow[] = [{ principal: `${orgName} admins`, kind: 'role', access: 'edit', via: 'Organisation role' }]
  for (const g of applying(nodes, nodeId, members, grants)) {
    rows.push({ principal: g.member.username, kind: 'user', access: g.access, via: g.from === nodeId ? DIRECT : g.from === null ? 'Organisation grant' : 'Folder grant' })
  }
  return rows.sort((a, b) => RANK[b.access] - RANK[a.access] || a.principal.localeCompare(b.principal))
}

export type Plan = { ok: true; changes: Change[] } | { ok: false; code: 'invalid' | 'not_found'; error: string }
const invalid = (error: string) => ({ ok: false as const, code: 'invalid' as const, error })

const diff = (before: Map<string | null, GrantAccess>, after: Map<string | null, GrantAccess>) =>
  [...new Set([...before.keys(), ...after.keys()])]
    .map((key) => ({ key, from: before.get(key) ?? null, to: after.get(key) ?? null }))
    .filter((c) => c.from !== c.to)

/** Replace the direct grants of one node (or account-wide). Rows an Admin may still hold from before are left alone. */
export function planTarget(nodeId: string | null, members: readonly Member[], grants: readonly StoredGrant[], wanted: TargetGrantsInput['grants']): Plan {
  if (new Set(wanted.map((w) => w.userId)).size !== wanted.length) return invalid(PERSON_TWICE)
  const byId = new Map(members.map((m) => [m.userId, m]))
  if (wanted.some((w) => !byId.has(w.userId))) return invalid(NOT_MEMBER)
  if (wanted.some((w) => byId.get(w.userId)!.isAdmin)) return invalid(ADMIN_HAS_ALL)
  const before = new Map<string | null, GrantAccess>(grants.filter((g) => g.nodeId === nodeId && byId.get(g.userId)?.isAdmin === false).map((g) => [g.userId, g.access]))
  const after = new Map<string | null, GrantAccess>(wanted.map((w) => [w.userId, w.access]))
  return { ok: true, changes: diff(before, after).map((c) => ({ nodeId, userId: c.key!, from: c.from, to: c.to })) }
}

/**
 * Replace one person's account-wide grant and their grants on LIVE items. Grants on deleted items are kept, so
 * restoring the item restores the access.
 */
export function planPerson(nodes: readonly ContentNode[], member: Member, grants: readonly StoredGrant[], input: PersonGrantsInput): Plan {
  if (member.isAdmin) return invalid(ADMIN_HAS_ALL)
  if (new Set(input.grants.map((g) => g.nodeId)).size !== input.grants.length) return invalid(ITEM_TWICE)
  const live = new Set(nodes.map((n) => n.id))
  if (input.grants.some((g) => !live.has(g.nodeId))) return { ok: false, code: 'not_found', error: 'Not found' }
  const before = new Map<string | null, GrantAccess>(
    grants.filter((g) => g.userId === member.userId && (g.nodeId === null || live.has(g.nodeId))).map((g) => [g.nodeId, g.access]),
  )
  const after = new Map<string | null, GrantAccess>(input.grants.map((g) => [g.nodeId, g.access]))
  if (input.account) after.set(null, input.account)
  return { ok: true, changes: diff(before, after).map((c) => ({ nodeId: c.key, userId: member.userId, from: c.from, to: c.to })) }
}

/**
 * The older URL sends the whole list back by username. Inherited and role rows may come back unchanged (ignored);
 * changing one is refused. An unknown name gets the same answer whether or not that login exists elsewhere.
 */
export function wantedFromRows(shown: readonly GrantRow[], sent: readonly GrantRow[], members: readonly Member[]): { ok: true; wanted: TargetGrantsInput['grants'] } | { ok: false; code: 'invalid'; error: string } {
  const derived = shown.filter((r) => r.via !== DIRECT)
  const isDirect = (r: GrantRow) => r.kind === 'user' && r.via === DIRECT
  const unchanged = (r: GrantRow) => derived.some((d) => d.principal === r.principal && d.kind === r.kind && d.access === r.access && d.via === r.via)
  if (sent.some((r) => !isDirect(r) && !unchanged(r))) return invalid(ONLY_DIRECT)
  const direct = sent.filter(isDirect)
  if (new Set(direct.map((r) => r.principal)).size !== direct.length) return invalid(PERSON_TWICE)
  const idOf = new Map(members.map((m) => [m.username, m.userId]))
  if (direct.some((r) => !idOf.has(r.principal))) return invalid(NOT_MEMBER)
  return { ok: true, wanted: direct.map((r) => ({ userId: idOf.get(r.principal)!, access: r.access })) }
}

/** Every grant row this person holds in the account, as removals (promotion to Admin, Y3). */
export const revokeAll = (userId: string, grants: readonly StoredGrant[]): Change[] =>
  grants.filter((g) => g.userId === userId).map((g) => ({ nodeId: g.nodeId, userId, from: g.access, to: null }))

/** The audit row of one change: node, person, old and new level. Nothing else. */
export const grantAudit = (c: Change) => ({
  action: 'grant.change',
  targetType: 'grant',
  targetId: c.nodeId ?? 'account',
  detail: { nodeId: c.nodeId, userId: c.userId, from: c.from, to: c.to },
})
