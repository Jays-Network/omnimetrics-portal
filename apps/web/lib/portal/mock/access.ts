import type { OrgAccess } from '@omnimetrics/types'
import type { Result } from '@/lib/admin/types'
import { atLeast, computeAccess, isOrgAdmin, visibleNodes, type AccessTree } from '../access-rule'
import {
  ADMINS_ONLY,
  PersonGrantsSchema,
  TargetGrantsSchema,
  grantAudit,
  personAccessView,
  planPerson,
  planTarget,
  targetAccessView,
  type Change,
  type Member,
  type PersonAccessView,
  type TargetAccessView,
  type TargetGrantsInput,
} from '../grant-logic'
import type { Portal } from '../types'
import { toClient } from '../tree'
import { audit, type Actor } from './admin'
import { MOCK_YOU, db } from './admin-store'
import { mockStore } from './content'
import { mockGrants, writeMockGrants } from './grants'

// MOCK of pg/grants.ts and of the per-node check. The rules are the shared pure ones; only the storage differs.

/** The mock has no session user id: every mock User is "you" unless a test says otherwise. */
export type MockAccess = OrgAccess & { mockUserId?: string }

export function mockMembers(ctx: Pick<OrgAccess, 'org'>): Member[] {
  return db().members
    .filter((m) => m.orgId === ctx.org.id)
    .map((m) => ({ userId: m.userId, username: db().users.find((u) => u.id === m.userId)!.username, active: m.active, isAdmin: m.role === 'admin' }))
}

/** What this person sees and edits (pg loadTree). Not an active member = nothing, unless an Admin. */
export function mockTree(ctx: MockAccess): AccessTree {
  const subject = ctx.mockUserId ?? MOCK_YOU
  const active = mockMembers(ctx).some((m) => m.userId === subject && m.active)
  return computeAccess(mockStore(ctx), ctx, active ? mockGrants(ctx).filter((g) => g.userId === subject) : [])
}

export function writeMockChanges(ctx: OrgAccess, actor: Actor | undefined, changes: readonly Change[]): void {
  writeMockGrants(ctx, changes)
  for (const c of changes) {
    const a = grantAudit(c)
    audit(ctx, actor ?? { id: '', username: 'unknown' }, a.action, a.targetType, a.targetId, a.detail)
  }
}

const gone: Result<never> = { ok: false, code: 'not_found', error: 'Not found' }
const forbid = (error = 'Not allowed.'): Result<never> => ({ ok: false, code: 'forbidden', error })
const invalid: Result<never> = { ok: false, code: 'invalid', error: 'Invalid request' }

const liveNodes = (ctx: OrgAccess) => toClient(mockStore(ctx))
const targetView = (ctx: OrgAccess, nodeId: string | null): { ok: true; view: TargetAccessView } => ({
  ok: true,
  view: targetAccessView(ctx.org.name, liveNodes(ctx), nodeId, mockMembers(ctx), mockGrants(ctx), isOrgAdmin(ctx)),
})
const personView = (ctx: OrgAccess, userId: string): Result<{ view: PersonAccessView }> => {
  const member = mockMembers(ctx).find((m) => m.userId === userId)
  return member ? { ok: true, view: personAccessView(ctx.org.name, liveNodes(ctx), member, mockGrants(ctx)) } : gone
}

function replace(ctx: OrgAccess, actor: Actor, nodeId: string | null, input: TargetGrantsInput): Result<{ view: TargetAccessView }> {
  const parsed = TargetGrantsSchema.safeParse(input)
  if (!parsed.success) return invalid
  if (nodeId !== null && !liveNodes(ctx).some((n) => n.id === nodeId)) return gone
  const plan = planTarget(nodeId, mockMembers(ctx), mockGrants(ctx), parsed.data.grants)
  if (!plan.ok) return plan
  writeMockChanges(ctx, actor, plan.changes)
  return targetView(ctx, nodeId)
}

export const mockAccess: Portal['access'] = {
  async node(ctx, nodeId) {
    const t = mockTree(ctx)
    if (!visibleNodes(t).some((n) => n.id === nodeId)) return gone
    return atLeast(t, nodeId, 'edit') ? targetView(ctx, nodeId) : forbid()
  },
  async setNode(ctx, actor, nodeId, input) {
    return isOrgAdmin(ctx) ? replace(ctx, actor, nodeId, input) : forbid(ADMINS_ONLY)
  },
  async account(ctx) {
    return isOrgAdmin(ctx) ? targetView(ctx, null) : gone
  },
  async setAccount(ctx, actor, input) {
    return isOrgAdmin(ctx) ? replace(ctx, actor, null, input) : gone
  },
  async person(ctx, userId) {
    return isOrgAdmin(ctx) ? personView(ctx, userId) : gone
  },
  async setPerson(ctx, actor, userId, input) {
    if (!isOrgAdmin(ctx)) return gone
    const parsed = PersonGrantsSchema.safeParse(input)
    if (!parsed.success) return invalid
    const member = mockMembers(ctx).find((m) => m.userId === userId)
    if (!member) return gone
    const plan = planPerson(liveNodes(ctx), member, mockGrants(ctx), parsed.data)
    if (!plan.ok) return plan
    writeMockChanges(ctx, actor, plan.changes)
    return personView(ctx, userId)
  },
}
