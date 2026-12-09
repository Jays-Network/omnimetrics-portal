import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DatasetsView } from '@/components/admin/datasets-view'
import { FormatProvider } from '@/components/fx/format-context'
import { DEFAULT_SETTINGS } from '@/lib/settings/model'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const EVIL = '<img src=x onerror=alert(1)>'
const field = (column: string, type: string, o: object = {}) => ({ column, label: column, type, aggregatable: false, position: 0, hiddenRoles: [], listed: false, sourceType: type, status: 'ok', ...o })
const dataset = (o: object = {}) => ({
  id: 'd1', key: 'units', label: EVIL, integrationId: 'i1', integrationName: 'Source', relation: 'reporting.units', namedQuery: null, hiddenRoles: [], scopeColumn: null, rowRules: [], storedTimezone: 'UTC',
  sourceChanged: true, syncedAt: '2026-12-01T08:00:00Z', createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-01T08:00:00Z',
  fields: [field('region', 'text', { listed: true, label: EVIL }), field('amount', 'number'), field('blob', 'unsupported'), field('moved', 'text', { listed: true, sourceType: 'number', status: 'changed' })], ...o,
})
const integrations = [{ id: 'i1', name: 'Source', relations: ['reporting.units'], managed: false }]

function stub(ds = dataset()) {
  const calls: { url: string; body?: { op?: string } }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    calls.push({ url, body })
    const payload = body?.op === 'delete' ? { ok: true } : { ok: true, datasets: [ds], integrations, dataset: ds, summary: { added: 0, missing: 0, changed: 0, skipped: 0 } }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return calls
}
const view = () => render(<FormatProvider settings={DEFAULT_SETTINGS}><DatasetsView orgSlug="worldrisk" orgName="Org" /></FormatProvider>)

describe('Datasets screen', () => {
  it('shows hostile labels as text, never as markup', async () => {
    stub()
    const { container } = view()
    await screen.findByRole('button', { name: /Open/ })
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getAllByText(EVIL).length).toBeGreaterThan(0)
    expect(screen.getByText('Admins and the director only')).toBeTruthy() // no scope column
  })
  it('opens the detail: fields, rules help, a changed type and its accept button; unsupported cannot be listed', async () => {
    stub()
    const { baseElement } = view()
    fireEvent.click(await screen.findByRole('button', { name: /Open/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Rules' })).toBeTruthy()
    expect(within(dialog).getByRole('heading', { name: 'Fields' })).toBeTruthy()
    expect((within(dialog).getByLabelText('List blob') as HTMLInputElement).disabled).toBe(true)
    expect((within(dialog).getByLabelText('amount can be summed') as HTMLInputElement).disabled).toBe(true) // not listed
    expect(within(dialog).getByText('Now number')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Accept new type' })).toBeTruthy()
    expect(baseElement.querySelector('img')).toBeNull()
    expect(within(dialog).getByRole('alert').textContent).toMatch(/data source has changed/)
  })
  it('save sends only what changed, and names a field by its column', async () => {
    const calls = stub()
    view()
    fireEvent.click(await screen.findByRole('button', { name: /Open/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText('List amount'))
    fireEvent.change(within(dialog).getByLabelText('Name of amount'), { target: { value: 'Amount paid' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save fields/ }))
    await waitFor(() => expect(calls.some((c) => c.body?.op === 'fields')).toBe(true))
    const sent = calls.find((c) => c.body?.op === 'fields')!.body as unknown as { patches: Record<string, unknown>[] }
    expect(sent.patches).toEqual([{ column: 'amount', label: 'Amount paid', listed: true }])
  })
  it('delete asks first and does nothing when declined', async () => {
    const calls = stub()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    view()
    fireEvent.click(await screen.findByRole('button', { name: /Open/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Delete / }))
    await waitFor(() => expect(window.confirm).toHaveBeenCalled())
    expect(calls.some((c) => c.body?.op === 'delete')).toBe(false)
  })
  it('server errors are shown as the sentence given, nothing else from the body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Not found.', detail: 'password authentication failed for user "x"' }), { status: 404 })))
    view()
    expect((await screen.findByRole('alert')).textContent).toBe('Not found.')
    expect(document.body.textContent).not.toMatch(/password authentication/)
  })
})
