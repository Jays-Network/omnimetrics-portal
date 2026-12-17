import type { Result } from '@/lib/admin/types'
import type { Actor } from '../mock/admin' // type only
import {
  ADMINS_ONLY,
  PersonGrantsSchema,
  TargetGrantsSchema,
  personAccessView,
  planPerson,
  planTarget,
  targetAccessView,
  type PersonAccessView,
  type PersonGrantsInput,
  type TargetAccessView,
  type TargetGrantsInput,
} from '../grant-logic'
import { toClient } from '../tree'
import { atLeast, isOrgAdmin, loadTree, requireView, visibleNodes } from './access'
import { withOrg } from './context'
import { lockGrants, readGrants, readMembers, writeChanges } from './grant-store'
import { assertOrgCtx, type OrgCtx } from './org'
import type { Tx } from './tx'

// Who has access: one folder or dashboard, the whole account, or one person. Changing is Admin-of-the-account and
// developer only; a User with an edit grant may read the list of their node (DECISIONS Y2).

const gone: Result<never> = { ok: false, code: 'not_found', error: 'Not found' }
const forbid = (error = 'Not allowed.'): Result<never> => ({ ok: false, code: 'forbidden', error })
const invalid: Result<never> = { ok: false, code: 'invalid', error: 'Invalid request' }

type TargetResult = Result<{ view: TargetAccessView }>
type PersonResult = Result<{ view: PersonAccessView }>

async function targetView(tx: Tx, ctx: OrgCtx, nodeId: string | null): Promise<{ ok: true; view: TargetAccessView }> {
  const nodes = toClient((await loadTree(tx, ctx)).stored)
  return { ok: true, view: targetAccessView(ctx.org.name, nodes, nodeId, await readMembers(tx, ctx), await readGrants(tx, ctx), isOrgAdmin(ctx)) }
}

/** A folder or dashboard. Hidden, deleted, unknown and another account's ids all answer "Not found". */
export async function node(ctx: OrgCtx, nodeId: string): Promise<TargetResult> {
  assertOrgCtx(ctx)
  requireView(ctx)
  return withOrg(ctx, async (tx): Promise<TargetResult> => {
    const t = await loadTree(tx, ctx)
    if (!visibleNodes(t).some((n) => n.id === nodeId)) return gone
    if (!atLeast(t, nodeId, 'edit')) return forbid()
    return targetView(tx, ctx, nodeId)
  })
}

async function replace(ctx: OrgCtx, actor: Actor, nodeId: string | null, input: TargetGrantsInput): Promise<TargetResult> {
  const parsed = TargetGrantsSchema.safeParse(input)
  if (!parsed.success) return invalid
  return withOrg(ctx, async (tx): Promise<TargetResult> => {
    await lockGrants(tx, ctx)
    if (nodeId !== null && !toClient((await loadTree(tx, ctx)).stored).some((n) => n.id === nodeId)) return gone
    const plan = planTarget(nodeId, await readMembers(tx, ctx), await readGrants(tx, ctx), parsed.data.grants)
    if (!plan.ok) return plan
    await writeChanges(tx, ctx, plan.changes, actor.ip)
    return targetView(tx, ctx, nodeId)
  })
}

export async function setNode(ctx: OrgCtx, actor: Actor, nodeId: string, input: TargetGrantsInput): Promise<TargetResult> {
  assertOrgCtx(ctx)
  requireView(ctx)
  if (!isOrgAdmin(ctx)) return forbid(ADMINS_ONLY)
  return replace(ctx, actor, nodeId, input)
}

/** Account-wide grants ("Everything in this account"). Not found for anyone who is not an Admin. */
export async function account(ctx: OrgCtx): Promise<TargetResult> {
  assertOrgCtx(ctx)
  if (!isOrgAdmin(ctx)) return gone
  return withOrg(ctx, (tx) => targetView(tx, ctx, null))
}

export async function setAccount(ctx: OrgCtx, actor: Actor, input: TargetGrantsInput): Promise<TargetResult> {
  assertOrgCtx(ctx)
  if (!isOrgAdmin(ctx)) return gone
  return replace(ctx, actor, null, input)
}

async function personView(tx: Tx, ctx: OrgCtx, userId: string): Promise<PersonResult> {
  const member = (await readMembers(tx, ctx)).find((m) => m.userId === userId)
  if (!member) return gone
  const nodes = toClient((await loadTree(tx, ctx)).stored)
  return { ok: true, view: personAccessView(ctx.org.name, nodes, member, await readGrants(tx, ctx)) }
}

export async function person(ctx: OrgCtx, userId: string): Promise<PersonResult> {
  assertOrgCtx(ctx)
  if (!isOrgAdmin(ctx)) return gone
  return withOrg(ctx, (tx) => personView(tx, ctx, userId))
}

export async function setPerson(ctx: OrgCtx, actor: Actor, userId: string, input: PersonGrantsInput): Promise<PersonResult> {
  assertOrgCtx(ctx)
  if (!isOrgAdmin(ctx)) return gone
  const parsed = PersonGrantsSchema.safeParse(input)
  if (!parsed.success) return invalid
  return withOrg(ctx, async (tx): Promise<PersonResult> => {
    await lockGrants(tx, ctx)
    const member = (await readMembers(tx, ctx)).find((m) => m.userId === userId)
    if (!member) return gone
    const nodes = toClient((await loadTree(tx, ctx)).stored)
    const plan = planPerson(nodes, member, await readGrants(tx, ctx), parsed.data)
    if (!plan.ok) return plan
    await writeChanges(tx, ctx, plan.changes, actor.ip)
    return personView(tx, ctx, userId)
  })
}
