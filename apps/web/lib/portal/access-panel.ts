import type { ContentNode, GrantAccess } from '@omnimetrics/types'
import type { PersonAccessView, PersonGrantsInput, TargetAccessView, TargetGrantsInput } from './grant-logic'
import { isAdmin, type TreeActor } from './tree'

// The logic of the one AccessPanel, without the screen: a list of rows (people for a folder, dashboard or the
// account; items for one person), what can still be added, and the body a save sends.

export const LEVEL_LABEL: Record<GrantAccess, string> = { view: 'As User (view)', edit: 'As Admin (edit)' }
export const LEVELS: GrantAccess[] = ['view', 'edit']

export interface Option { id: string; label: string }
export interface Draft {
  rows: (Option & { access: GrantAccess })[]
  /** One person only: their "Everything in this account" level. Null = none (and for the other two targets). */
  account: GrantAccess | null
}

const personLabel = (p: { username: string; active: boolean }) => (p.active ? p.username : `${p.username} (inactive)`)
export const isPersonView = (v: TargetAccessView | PersonAccessView): v is PersonAccessView => 'grants' in v

export function draftOf(view: TargetAccessView | PersonAccessView): Draft {
  if (isPersonView(view)) return { account: view.account, rows: view.grants.map((g) => ({ id: g.nodeId, label: g.path, access: g.access })) }
  return { account: null, rows: view.direct.map((d) => ({ id: d.userId, label: personLabel(d), access: d.access })) }
}

export function optionsOf(view: TargetAccessView | PersonAccessView): Option[] {
  if (isPersonView(view)) return view.nodes.map((n) => ({ id: n.nodeId, label: n.path }))
  return view.members.map((m) => ({ id: m.userId, label: personLabel(m) }))
}

/** Options not already in the list: nothing can be listed twice. */
export const addable = (draft: Draft, options: readonly Option[]): Option[] => options.filter((o) => !draft.rows.some((r) => r.id === o.id))

export const addRow = (draft: Draft, option: Option, access: GrantAccess): Draft =>
  draft.rows.some((r) => r.id === option.id) ? draft : { ...draft, rows: [...draft.rows, { ...option, access }] }
export const removeRow = (draft: Draft, id: string): Draft => ({ ...draft, rows: draft.rows.filter((r) => r.id !== id) })
export const setLevel = (draft: Draft, id: string, access: GrantAccess): Draft => ({ ...draft, rows: draft.rows.map((r) => (r.id === id ? { ...r, access } : r)) })

const key = (d: Draft) => JSON.stringify([d.account, d.rows.map((r) => `${r.id}:${r.access}`).sort()])
export const isDirty = (saved: Draft, draft: Draft): boolean => key(saved) !== key(draft)

export const targetBody = (draft: Draft): TargetGrantsInput => ({ grants: draft.rows.map((r) => ({ userId: r.id, access: r.access })) })
export const personBody = (draft: Draft): PersonGrantsInput => ({ account: draft.account, grants: draft.rows.map((r) => ({ nodeId: r.id, access: r.access })) })

/** The empty state of a User who can see nothing (PLAN_ACCOUNTS D3), or null when it does not apply. */
export function noAccessMessage(actor: TreeActor, nodes: readonly ContentNode[], orgName: string): string | null {
  if (isAdmin(actor) || nodes.length > 0) return null
  return `You don't have access to any dashboards in ${orgName} yet. Ask an admin of ${orgName}.`
}

export const MOVE_NOTE = 'Access set on this item moves with it. Access it had through its old folders is gone.'
