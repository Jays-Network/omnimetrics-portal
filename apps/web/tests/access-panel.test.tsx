import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { capabilitiesFor, type ContentNode, type Role } from '@omnimetrics/types'
import { AccessPanel } from '@/components/access/access-panel'
import { addRow, addable, draftOf, isDirty, noAccessMessage, optionsOf, personBody, removeRow, setLevel, targetBody } from '@/lib/portal/access-panel'
import { personAccessView, targetAccessView, type Member } from '@/lib/portal/grant-logic'

const nodes: ContentNode[] = [
  { id: 'f', parentId: null, kind: 'folder', name: 'Fleet', position: 0 },
  { id: 'd', parentId: 'f', kind: 'dashboard', name: 'Daily', position: 0 },
]
const members: Member[] = [
  { userId: 'a', username: 'ann', active: true, isAdmin: true },
  { userId: 'u', username: 'uma', active: true, isAdmin: false },
  { userId: 'v', username: 'vic', active: false, isAdmin: false },
]
const grants = [
  { userId: 'u', nodeId: 'f', access: 'edit' as const },
  { userId: 'a', nodeId: 'd', access: 'view' as const }, // left over from before a promotion: never shown
]
const actor = (role: Role) => ({ role, isPlatform: false, capabilities: capabilitiesFor(role, false) })

describe('panel logic', () => {
  const view = targetAccessView('Acme', nodes, 'd', members, grants, true)
  it('shows direct and inherited rows, never an Admin', () => {
    expect(view.direct).toEqual([])
    expect(view.inherited).toEqual([{ userId: 'u', username: 'uma', active: true, access: 'edit', source: 'Folder: Fleet' }])
    expect(optionsOf(view)).toEqual([{ id: 'u', label: 'uma' }, { id: 'v', label: 'vic (inactive)' }])
  })
  it('add, change, remove, dirty and the body sent', () => {
    const saved = draftOf(view)
    let d = addRow(saved, { id: 'u', label: 'uma' }, 'view')
    expect(addRow(d, { id: 'u', label: 'uma' }, 'edit')).toBe(d) // never twice
    expect(addable(d, optionsOf(view)).map((o) => o.id)).toEqual(['v'])
    expect(isDirty(saved, d)).toBe(true)
    d = setLevel(d, 'u', 'edit')
    expect(targetBody(d)).toEqual({ grants: [{ userId: 'u', access: 'edit' }] })
    expect(isDirty(saved, removeRow(d, 'u'))).toBe(false)
  })
})

describe('per-person model', () => {
  it('lists the direct grants with their path, and the account-wide level', () => {
    const view = personAccessView('Acme', nodes, members[1]!, [...grants, { userId: 'u', nodeId: null, access: 'view' }, { userId: 'u', nodeId: 'deleted', access: 'view' }])
    expect(view).toMatchObject({ isAdmin: false, account: 'view', grants: [{ nodeId: 'f', path: 'Fleet', access: 'edit' }] })
    expect(view.nodes.map((n) => n.path)).toEqual(['Fleet', 'Fleet / Daily'])
    const d = addRow(draftOf(view), { id: 'd', label: 'Fleet / Daily' }, 'view')
    expect(personBody(d)).toEqual({ account: 'view', grants: [{ nodeId: 'f', access: 'edit' }, { nodeId: 'd', access: 'view' }] })
    expect(isDirty(draftOf(view), { ...draftOf(view), account: null })).toBe(true)
  })
  it('an Admin has no rows and nothing to add', () => {
    expect(personAccessView('Acme', nodes, members[0]!, grants)).toMatchObject({ isAdmin: true, account: null, grants: [], nodes: [] })
  })
})

describe('empty state', () => {
  it('only for a User who sees nothing', () => {
    expect(noAccessMessage(actor('user'), [], 'Acme')).toBe("You don't have access to any dashboards in Acme yet. Ask an admin of Acme.")
    expect(noAccessMessage(actor('user'), nodes, 'Acme')).toBeNull()
    expect(noAccessMessage(actor('admin'), [], 'Acme')).toBeNull()
  })
})

describe('AccessPanel', () => {
  afterEach(() => vi.unstubAllGlobals())
  const respond = (view: unknown) => {
    const fetch = vi.fn(async (..._a: unknown[]) => ({ ok: true, json: async () => ({ view }) }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('an Admin picks a member, gives As Admin and saves by user id', async () => {
    const fetch = respond(targetAccessView('Acme', nodes, 'f', members, [], true))
    render(<AccessPanel orgSlug="acme" target={{ type: 'node', nodeId: 'f' }} />)
    fireEvent.change(await screen.findByLabelText('Person to add'), { target: { value: 'u' } })
    fireEvent.change(screen.getByLabelText('Access to give'), { target: { value: 'edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(fetch.mock.calls[1]![0]).toBe('/api/portal/o/acme/access/nodes/f')
    expect(JSON.parse((fetch.mock.calls[1]![1] as { body: string }).body)).toEqual({ grants: [{ userId: 'u', access: 'edit' }] })
  })
  it('without canManage it is read-only', async () => {
    respond(targetAccessView('Acme', nodes, 'f', members, grants, false))
    render(<AccessPanel orgSlug="acme" target={{ type: 'node', nodeId: 'f' }} />)
    expect(await screen.findByRole('rowheader', { name: 'uma' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })
})
