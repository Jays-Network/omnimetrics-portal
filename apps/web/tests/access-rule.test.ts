import { describe, expect, it } from 'vitest'
import { capabilitiesFor, type ContentOp, type GrantAccess, type OrgAccess, type Role } from '@omnimetrics/types'
import { chainOf, checkGrants, computeAccess, nearestGrant, visibleNodes, type Grant } from '@/lib/portal/access-rule'
import { applyOp, type StoredNode } from '@/lib/portal/tree'

// The pure rule both portals use: the D matrix of docs/PLAN_ACCOUNTS.md.
//   top / mid / leaf (dashboard)      top / side (dashboard)      other (second top folder)

const n = (id: string, parentId: string | null, kind: StoredNode['kind'] = 'folder', deletedBatch?: string): StoredNode =>
  ({ id, parentId, kind, name: id, position: 0, ...(deletedBatch ? { deletedBatch } : {}) })
const TREE = [n('top', null), n('mid', 'top'), n('leaf', 'mid', 'dashboard'), n('side', 'top', 'dashboard'), n('other', null)]
const org = (role: Role, isPlatform = false): OrgAccess => ({ org: { id: 'o', slug: 'o', name: 'O', status: 'active' }, role, isPlatform, capabilities: capabilitiesFor(role, isPlatform) })
const user = org('user')
const admin = org('admin')
const g = (nodeId: string | null, access: GrantAccess): Grant => ({ nodeId, access })
const levels = (grants: Grant[], who = user, tree = TREE) => Object.fromEntries(computeAccess(tree, who, grants).level)
const seen = (grants: Grant[], who = user, tree = TREE) => visibleNodes(computeAccess(tree, who, grants), who).map((x) => x.id).sort()

describe('who has what', () => {
  it('Admins and the developer edit everything, and grant rows are ignored for them', () => {
    for (const who of [admin, org('admin', true), org('user', true)]) {
      expect(levels([g('leaf', 'view')], who)).toEqual({ top: 'edit', mid: 'edit', leaf: 'edit', side: 'edit', other: 'edit' })
    }
    expect(visibleNodes(computeAccess(TREE, admin, []), admin).some((x) => x.canEdit)).toBe(false)
  })
  it('a User has default deny', () => {
    expect(levels([])).toEqual({})
    expect(seen([])).toEqual([])
  })
  it('a node grant covers that node only, and shows the folder names leading to it', () => {
    expect(levels([g('leaf', 'view')])).toEqual({ leaf: 'view' })
    expect(seen([g('leaf', 'view')])).toEqual(['leaf', 'mid', 'top'])
  })
  it('a folder grant covers everything inside it and nothing beside it', () => {
    expect(levels([g('mid', 'edit')])).toEqual({ mid: 'edit', leaf: 'edit' })
    expect(seen([g('mid', 'edit')])).toEqual(['leaf', 'mid', 'top'])
    const nodes = visibleNodes(computeAccess(TREE, user, [g('mid', 'edit')]), user)
    expect(nodes.filter((x) => x.canEdit).map((x) => x.id).sort()).toEqual(['leaf', 'mid'])
  })
  it('the account-wide grant covers every node', () => {
    expect(levels([g(null, 'view')])).toEqual({ top: 'view', mid: 'view', leaf: 'view', side: 'view', other: 'view' })
  })
  it('narrowing: a nearer "As User" beats a broader "As Admin"', () => {
    expect(levels([g(null, 'edit'), g('mid', 'view')])).toEqual({ top: 'edit', mid: 'view', leaf: 'view', side: 'edit', other: 'edit' })
    expect(levels([g('top', 'edit'), g('leaf', 'view')]).leaf).toBe('view')
  })
  it('widening: a nearer "As Admin" beats a broader "As User"', () => {
    expect(levels([g(null, 'view'), g('mid', 'edit')])).toEqual({ top: 'view', mid: 'edit', leaf: 'edit', side: 'view', other: 'view' })
  })
  it('deleted ancestors: nothing under a deleted folder is visible, and the grant applies again after restore', () => {
    const gone = TREE.map((x) => (['mid', 'leaf'].includes(x.id) ? { ...x, deletedBatch: 'b1' } : x))
    expect(seen([g('mid', 'edit')], user, gone)).toEqual([])
    expect(seen([g('leaf', 'view')], user, gone)).toEqual([])
    expect(seen([g(null, 'view')], user, gone)).toEqual(['other', 'side', 'top'])
    expect(seen([g('mid', 'edit')])).toEqual(['leaf', 'mid', 'top'])
  })
  it('chain and nearest grant: own node first, folders upwards, account last; a loop stops', () => {
    expect(chainOf(new Map(TREE.map((x) => [x.id, x.parentId])), 'leaf')).toEqual(['leaf', 'mid', 'top'])
    expect(chainOf(new Map([['a', 'b'], ['b', 'a']]), 'a')).toEqual(['a', 'b'])
    expect(nearestGrant(['leaf', 'mid'], new Map<string | null, GrantAccess>([[null, 'edit'], ['mid', 'view']]))).toEqual({ from: 'mid', access: 'view' })
    expect(nearestGrant(['leaf'], new Map())).toBeUndefined()
  })
})

describe('writes (checkGrants, then the tree rules)', () => {
  /** What a User with these grants gets for one operation, exactly as pg and the mock run it. */
  const run = (grants: Grant[], op: ContentOp, tree = TREE) => {
    const r = checkGrants(computeAccess(tree, user, grants), user, op) ?? applyOp(tree, user, op)
    return r.ok ? 'ok' : r.code
  }
  const create = (parentId: string | null): ContentOp => ({ op: 'create', kind: 'folder', parentId, name: 'New' })

  it('an edit grant on a folder edits inside it and nowhere else', () => {
    const grants = [g('mid', 'edit')]
    expect(run(grants, create('mid'))).toBe('ok')
    expect(run(grants, { op: 'rename', id: 'leaf', name: 'x' })).toBe('ok')
    expect(run(grants, create('top'))).toBe('forbidden')
    expect(run(grants, create('other'))).toBe('not_found')
    expect(run(grants, { op: 'rename', id: 'side', name: 'x' })).toBe('not_found')
    expect(run(grants, { op: 'move', id: 'leaf', parentId: 'top' })).toBe('forbidden')
    expect(run(grants, { op: 'move', id: 'leaf', parentId: 'other' })).toBe('invalid')
    expect(run(grants, { op: 'delete', id: 'leaf' })).toBe('ok')
  })
  it('top-level folders stay Admin-only even with an account-wide edit grant', () => {
    const grants = [g(null, 'edit')]
    expect(run(grants, create(null))).toBe('forbidden')
    expect(run(grants, { op: 'rename', id: 'other', name: 'x' })).toBe('forbidden')
    expect(run(grants, { op: 'delete', id: 'top' })).toBe('forbidden')
    expect(run(grants, create('other'))).toBe('ok')
  })
  it('a narrower grant further down blocks deleting the folder above it', () => {
    expect(run([g(null, 'edit'), g('leaf', 'view')], { op: 'delete', id: 'mid' })).toBe('forbidden')
    expect(run([g(null, 'edit')], { op: 'delete', id: 'mid' })).toBe('ok')
  })
  it('a view grant changes nothing', () => {
    for (const op of [create('mid'), { op: 'rename', id: 'leaf', name: 'x' }, { op: 'delete', id: 'mid' }] satisfies ContentOp[]) {
      expect(run([g(null, 'view')], op), op.op).toBe('forbidden')
    }
  })
  it('restore needs edit on the deleted root, whatever the batch id looks like', () => {
    for (const batch of ['del-1', 'mid~123']) {
      const gone = TREE.map((x) => (['mid', 'leaf'].includes(x.id) ? { ...x, deletedBatch: batch } : x))
      const op: ContentOp = { op: 'restore', batchId: batch }
      expect(run([g('top', 'edit')], op, gone), batch).toBe('ok')
      expect(run([g('top', 'view')], op, gone), batch).toBe('forbidden')
      expect(run([g('other', 'edit')], op, gone), batch).toBe('not_found')
    }
  })
})
