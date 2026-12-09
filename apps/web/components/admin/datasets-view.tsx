'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useFormat } from '@/components/fx/format-context'
import {
  KEY_RE, ROLE_IDS, isUsableType, type DatasetRow, type FieldPatch, type FieldRow, type IntegrationOption, type RoleId, type RowRule, type SyncSummary,
} from '@/lib/datasets/model'
import { cn } from '@/lib/utils'
import { DataTable, Drawer, Field, MockBanner, Pill, Status, api, btnCls, dangerCls, inputCls, primaryCls, useBusy } from './ui'

// The director's Datasets screen. EVERYTHING shown here (labels, column names, relation names, rule values) is untrusted text
// that may have been written by anyone with database access: it is only ever rendered as React text, never as markup.
// No driver text reaches this screen: errors are the server's generic sentences.

interface Data { datasets: DatasetRow[]; integrations: IntegrationOption[] }
type Msg = { text: string; error?: boolean } | null
const ROLE_LABEL: Record<RoleId, string> = { admin: 'Admins', builder: 'Builders', viewer: 'Viewers' }

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'd_$1').slice(0, 40)
const sameSet = (a: readonly string[], b: readonly string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const timeZones = (): string[] => { try { return ['UTC', ...Intl.supportedValuesOf('timeZone')] } catch { return ['UTC'] } }

function statusOf(d: DatasetRow): { label: string; tone: 'ok' | 'bad' | 'muted' } {
  if (d.sourceChanged) return { label: 'Source changed', tone: 'bad' }
  if (!d.syncedAt) return { label: 'Not synced', tone: 'muted' }
  return { label: 'OK', tone: 'ok' }
}

// ------------------------------------------------------------------ the screen
export function DatasetsView({ orgSlug, orgName }: { orgSlug: string; orgName: string }) {
  const base = `/api/portal/o/${encodeURIComponent(orgSlug)}/datasets`
  const fmt = useFormat()
  const [data, setData] = useState<Data | null>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [busy, run] = useBusy()

  const load = useCallback(async () => {
    const r = await api<Data>(base, 'GET')
    if (r.ok) setData(r.data); else setMsg({ text: r.error, error: true })
  }, [base])
  useEffect(() => { void load() }, [load])

  const open = data?.datasets.find((d) => d.id === detail) ?? null
  const replace = (d: DatasetRow) => setData((x) => (x ? { ...x, datasets: x.datasets.map((y) => (y.id === d.id ? d : y)) } : x))

  return (
    <div data-page-frame className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex shrink-0 flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-lg font-semibold leading-tight">Datasets</h1>
          <p className="text-sm text-brand-text-muted">{orgName}: choose which tables and columns of a connection people can build panels from, and the rules that apply to them.</p>
        </div>
        <button type="button" className={primaryCls} onClick={() => setCreating(true)} disabled={!data}><Plus className="size-4" aria-hidden /> New dataset</button>
      </div>
      <MockBanner />
      <Status msg={msg} />

      <div className="min-h-0 flex-1 overflow-y-auto" data-scroll="grid" tabIndex={-1}>
        {!data ? null : data.datasets.length === 0 ? (
          <p role="status" className="rounded-md border border-brand-border p-4 text-sm text-brand-text-muted">No datasets yet. A dataset starts from one table or view that a connection allows. Press “New dataset”.</p>
        ) : (
          <DataTable caption="Datasets" head={['Dataset', 'Connection and relation', 'Listed fields', 'Who can run it', 'State', '']}>
            {data.datasets.map((d) => {
              const st = statusOf(d)
              const listed = d.fields.filter((f) => f.listed).length
              return (
                <tr key={d.id} className="border-t border-brand-border align-top">
                  <th scope="row" className="px-3 py-2 text-left font-medium"><span className="block">{d.label}</span><code className="text-xs text-brand-text-muted">{d.key}</code></th>
                  <td className="px-3 py-2"><span className="block">{d.integrationName}</span><code className="text-xs text-brand-text-muted">{d.relation ?? '(none)'}</code></td>
                  <td className="px-3 py-2 tabular">{listed} of {d.fields.length}</td>
                  <td className="px-3 py-2 text-xs">{d.scopeColumn ? 'Everyone with access' : 'Admins and the director only'}</td>
                  <td className="px-3 py-2"><Pill tone={st.tone}>{st.label}</Pill></td>
                  <td className="px-3 py-2 text-right"><button type="button" className={btnCls} onClick={() => setDetail(d.id)} aria-label={`Open ${d.label}`}>Open</button></td>
                </tr>
              )
            })}
          </DataTable>
        )}
      </div>

      {creating && data ? (
        <CreateDrawer base={base} integrations={data.integrations} onClose={() => setCreating(false)} onDone={async (d, text, error) => { setCreating(false); setMsg({ text, error }); await load(); setDetail(d.id) }} />
      ) : null}

      {open ? (
        <Drawer wide title={open.label} onClose={() => setDetail(null)} footer={<>
          <button type="button" className={dangerCls} disabled={busy} aria-label={`Delete ${open.label}`} onClick={() => void run(async () => {
            if (!window.confirm(`Delete the dataset "${open.label}"? Panels that use it will stop loading. The data source itself is not touched.`)) return
            const r = await api(base, 'POST', { op: 'delete', id: open.id })
            setMsg(r.ok ? { text: 'Dataset deleted.' } : { text: r.error, error: true })
            if (r.ok) setDetail(null)
            await load()
          })}><Trash2 className="size-3.5" aria-hidden /> Delete dataset</button>
        </>}>
          <DatasetDetail key={`${open.id}:${open.updatedAt}`} base={base} d={open} fmt={fmt} busy={busy} run={run} onChanged={replace} reload={load} msg={msg} setMsg={setMsg} />
        </Drawer>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ create
function CreateDrawer({ base, integrations, onClose, onDone }: { base: string; integrations: IntegrationOption[]; onClose: () => void; onDone: (d: DatasetRow, text: string, error?: boolean) => Promise<void> }) {
  const usable = integrations.filter((i) => i.relations.length > 0)
  const [integrationId, setIntegrationId] = useState(usable[0]?.id ?? '')
  const relations = usable.find((i) => i.id === integrationId)?.relations ?? []
  const [relation, setRelation] = useState(relations[0] ?? '')
  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [keyEdited, setKeyEdited] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [busy, run] = useBusy()
  const effectiveKey = keyEdited ? key : slug(label)
  const ok = !!integrationId && relations.includes(relation) && label.trim().length > 0 && KEY_RE.test(effectiveKey)

  const create = () => run(async () => {
    const made = await api<{ dataset: DatasetRow }>(base, 'POST', { op: 'create', input: { key: effectiveKey, label: label.trim(), integrationId, relation } })
    if (!made.ok) { setMsg({ text: made.error, error: true }); return }
    // Read the column list right away; the columns arrive proposed, none of them listed.
    const synced = await api<{ dataset: DatasetRow; summary: SyncSummary }>(base, 'POST', { op: 'sync', id: made.data.dataset.id })
    if (synced.ok) await onDone(synced.data.dataset, `Dataset created. ${synced.data.summary.added} columns proposed: choose which to list.`)
    else await onDone(made.data.dataset, `Dataset created, but the columns could not be read: ${synced.error}`, true)
  })

  return (
    <Drawer title="New dataset" onClose={onClose} footer={<>
      <button type="button" className={btnCls} onClick={onClose}>Cancel</button>
      <button type="button" className={primaryCls} onClick={() => void create()} disabled={busy || !ok}>Create and read columns</button>
    </>}>
      <MockBanner />
      {usable.length === 0 ? <p role="status" className="text-sm text-brand-text-muted">No connection lists a table or view yet. Add the relations a dataset may read to the connection first (Integrations).</p> : (
        <>
          <Field id="n-int" label="Connection"><select id="n-int" className={inputCls} value={integrationId} onChange={(e) => { setIntegrationId(e.target.value); setRelation(usable.find((i) => i.id === e.target.value)?.relations[0] ?? '') }}>
            {usable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select></Field>
          <Field id="n-rel" label="Table or view" hint="Only what the connection allows is offered. Only its column names and types are read now, never the data.">
            <select id="n-rel" className={inputCls} value={relation} onChange={(e) => setRelation(e.target.value)}>{relations.map((r) => <option key={r} value={r}>{r}</option>)}</select>
          </Field>
          <Field id="n-label" label="Name"><input id="n-label" className={inputCls} maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
          <Field id="n-key" label="Key" hint="Used inside saved panels. Lower-case letters, digits and _; it cannot be changed later."><input id="n-key" className={inputCls} maxLength={63} spellCheck={false} value={effectiveKey} onChange={(e) => { setKeyEdited(true); setKey(e.target.value) }} /></Field>
        </>
      )}
      <Status msg={msg} />
    </Drawer>
  )
}

// ------------------------------------------------------------------ detail
interface FieldDraft { label: string; listed: boolean; aggregatable: boolean; seen: RoleId[] }
interface RuleDraft { column: string; op: RowRule['op']; values: string; ci: boolean }
type Run = ReturnType<typeof useBusy>[1]

// The message lives in the parent: a save changes `updatedAt`, which remounts this component (fresh drafts from the saved row).
function DatasetDetail({ base, d, fmt, busy, run, onChanged, reload, msg, setMsg }: { base: string; d: DatasetRow; fmt: ReturnType<typeof useFormat>; busy: boolean; run: Run; onChanged: (d: DatasetRow) => void; reload: () => Promise<void>; msg: Msg; setMsg: (m: Msg) => void }) {
  const post = async <T extends { dataset: DatasetRow }>(body: unknown, done: string) => {
    const r = await api<T>(base, 'POST', body)
    if (r.ok) { onChanged(r.data.dataset); setMsg({ text: done }) } else setMsg({ text: r.error, error: true })
    return r
  }

  // ---- details
  const [label, setLabel] = useState(d.label)
  const [seenBy, setSeenBy] = useState<RoleId[]>(ROLE_IDS.filter((r) => !d.hiddenRoles.includes(r)))
  const saveDetails = () => run(async () => { await post({ op: 'update', id: d.id, patch: { label, hiddenRoles: ROLE_IDS.filter((r) => !seenBy.includes(r)) } }, 'Details saved.') })

  // ---- fields
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() => Object.fromEntries(d.fields.map((f) => [f.column, { label: f.label, listed: f.listed, aggregatable: f.aggregatable, seen: ROLE_IDS.filter((r) => !f.hiddenRoles.includes(r)) }])))
  const setField = (column: string, patch: Partial<FieldDraft>) => setDrafts((x) => ({ ...x, [column]: { ...x[column]!, ...patch } }))
  const patches = useMemo(() => d.fields.flatMap((f): FieldPatch[] => {
    const x = drafts[f.column]
    if (!x) return []
    const p: FieldPatch = { column: f.column }
    if (x.label.trim() && x.label !== f.label) p.label = x.label.trim()
    if (x.listed !== f.listed) p.listed = x.listed
    if (x.aggregatable !== f.aggregatable) p.aggregatable = x.aggregatable
    const hidden = ROLE_IDS.filter((r) => !x.seen.includes(r))
    if (!sameSet(hidden, f.hiddenRoles)) p.hiddenRoles = hidden
    return Object.keys(p).length > 1 ? [p] : []
  }), [d.fields, drafts])
  const saveFields = () => run(async () => { if (patches.length) await post({ op: 'fields', id: d.id, patches }, 'Fields saved.') })
  const accept = (f: FieldRow) => run(async () => { await post({ op: 'fields', id: d.id, patches: [{ column: f.column, listed: true }] }, `Accepted the new type of ${f.column}.`) })
  const sync = () => run(async () => {
    const r = await post<{ dataset: DatasetRow; summary: SyncSummary }>({ op: 'sync', id: d.id }, 'Columns read.')
    if (r.ok) setMsg({ text: `Columns read: ${r.data.summary.added} new, ${r.data.summary.missing} gone, ${r.data.summary.changed} listed with a new type${r.data.summary.skipped ? `, ${r.data.summary.skipped} skipped (name not usable)` : ''}.` })
    await reload()
  })

  // ---- rules
  const textCols = d.fields.filter((f) => f.listed && f.status === 'ok' && f.type === 'text')
  const [scope, setScope] = useState(d.scopeColumn ?? '')
  const [rules, setRules] = useState<RuleDraft[]>(d.rowRules.map((r) => ({ column: r.column, op: r.op, values: r.values.join('\n'), ci: r.ci })))
  const [zone, setZone] = useState(d.storedTimezone)
  const zones = useMemo(timeZones, [])
  const setRule = (i: number, p: Partial<RuleDraft>) => setRules((x) => x.map((r, k) => (k === i ? { ...r, ...p } : r)))
  const saveRules = () => run(async () => {
    const rowRules = rules.map((r) => ({ column: r.column, op: r.op, values: r.values.split('\n').map((v) => v.trim()).filter(Boolean), ci: r.ci }))
    await post({ op: 'update', id: d.id, patch: { scopeColumn: scope || null, rowRules, storedTimezone: zone } }, 'Rules saved.')
  })

  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-brand-text-muted">Connection</dt><dd>{d.integrationName}</dd>
        <dt className="text-brand-text-muted">Table or view</dt><dd><code>{d.relation ?? '(none)'}</code></dd>
        <dt className="text-brand-text-muted">Columns last read</dt><dd>{d.syncedAt ? fmt.dateTime(d.syncedAt) : 'Never'}</dd>
      </dl>
      {d.sourceChanged ? (
        <p role="alert" className="rounded-md border border-brand-danger p-2.5 text-sm text-brand-danger">
          The data source has changed: a listed column is gone from it or has another type there. Rules cannot name such a column until it is fixed. Accept the new type, or unlist the column, or restore it at the source and read the columns again.
        </p>
      ) : null}
      <Status msg={msg} />

      <section aria-labelledby="ds-details" className="space-y-2">
        <h3 id="ds-details" className="font-display text-sm font-semibold">Details</h3>
        <Field id="d-label" label="Name"><input id="d-label" className={inputCls} maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <fieldset className="text-sm"><legend className="mb-0.5 text-xs font-medium">Who can use this dataset</legend>
          <div className="flex flex-wrap gap-3">
            {ROLE_IDS.map((r) => <label key={r} className="flex items-center gap-1.5"><input type="checkbox" className="size-4 accent-[var(--brand-accent)]" checked={seenBy.includes(r)} onChange={(e) => setSeenBy((x) => (e.target.checked ? [...x, r] : x.filter((y) => y !== r)))} /> {ROLE_LABEL[r]}</label>)}
          </div>
          <p className="mt-0.5 text-xs text-brand-text-muted">The director always can. A dataset with no scope column (see Rules) is available to admins and the director only, whatever is ticked here.</p>
        </fieldset>
        <button type="button" className={btnCls} onClick={() => void saveDetails()} disabled={busy}>Save details</button>
      </section>

      <section aria-labelledby="ds-fields" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="ds-fields" className="font-display text-sm font-semibold">Fields</h3>
          <button type="button" className={btnCls} onClick={() => void sync()} disabled={busy} aria-label={`Read the columns of ${d.label} again`}><RefreshCw className="size-3.5" aria-hidden /> Read columns</button>
        </div>
        <p className="text-xs text-brand-text-muted">Columns arrive proposed and unlisted. Only listed columns exist for anyone else. Give each one a plain-language name and choose who sees it. Reading the columns never reads any data. Number columns can be added up when “Can be summed” is ticked. JSON and array columns can be listed for display only; they can never be filtered or grouped. Unsupported types cannot be listed.</p>
        {d.fields.length === 0 ? <p role="status" className="text-sm text-brand-text-muted">No columns yet. Press “Read columns”.</p> : (
          <DataTable caption={`Fields of ${d.label}`} head={['List', 'Column', 'Type', 'Name', 'Can be summed', 'Who sees it', 'State']}>
            {d.fields.map((f) => {
              const x = drafts[f.column]!
              const can = f.type !== 'unsupported' && f.status !== 'missing'
              return (
                <tr key={f.column} className="border-t border-brand-border align-top">
                  <td className="px-3 py-2"><input type="checkbox" className="size-4 accent-[var(--brand-accent)]" checked={x.listed} disabled={!can && !x.listed} aria-label={`List ${f.column}`} onChange={(e) => setField(f.column, { listed: e.target.checked, ...(e.target.checked ? {} : { aggregatable: false }) })} /></td>
                  <th scope="row" className="px-3 py-2 text-left font-normal"><code className="break-all">{f.column}</code></th>
                  <td className="px-3 py-2 text-xs">{f.type}{f.type === 'unsupported' ? ' (cannot be listed)' : isUsableType(f.type) ? '' : ' (display only)'}</td>
                  <td className="px-3 py-2"><input className={cn(inputCls, 'h-8 min-w-[9rem]')} maxLength={120} value={x.label} aria-label={`Name of ${f.column}`} onChange={(e) => setField(f.column, { label: e.target.value })} /></td>
                  <td className="px-3 py-2"><input type="checkbox" className="size-4 accent-[var(--brand-accent)]" checked={x.aggregatable} disabled={f.type !== 'number' || !x.listed} aria-label={`${f.column} can be summed`} onChange={(e) => setField(f.column, { aggregatable: e.target.checked })} /></td>
                  <td className="px-3 py-2">
                    <div role="group" aria-label={`Who sees ${f.column}`} className="flex flex-wrap gap-x-2 text-xs">
                      {ROLE_IDS.map((r) => <label key={r} className="flex items-center gap-1"><input type="checkbox" className="size-3.5 accent-[var(--brand-accent)]" checked={x.seen.includes(r)} onChange={(e) => setField(f.column, { seen: e.target.checked ? [...x.seen, r] : x.seen.filter((y) => y !== r) })} />{ROLE_LABEL[r]}</label>)}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {f.status === 'ok' ? (f.sourceType === null ? 'Not read' : 'OK') : f.status === 'missing' ? <Pill tone="bad">Gone from source</Pill> : (
                      <span className="space-y-1"><Pill tone="bad">Now {f.sourceType}</Pill><button type="button" className={cn(btnCls, 'mt-1 block px-2 py-0.5 text-xs')} onClick={() => void accept(f)} disabled={busy || !f.listed}>Accept new type</button></span>
                    )}
                  </td>
                </tr>
              )
            })}
          </DataTable>
        )}
        <button type="button" className={primaryCls} onClick={() => void saveFields()} disabled={busy || patches.length === 0}>Save fields{patches.length ? ` (${patches.length})` : ''}</button>
      </section>

      <section aria-labelledby="ds-rules" className="space-y-3">
        <h3 id="ds-rules" className="font-display text-sm font-semibold">Rules</h3>
        <p className="text-xs text-brand-text-muted">Rules are stored as plain data and applied by the platform when the dataset is queried (a later stage). They can only name listed text columns.</p>
        <Field id="r-scope" label="Scope column" hint="The column that says which part of the data a person may see (for example a client or a site). With none, only admins and the director can use this dataset.">
          <select id="r-scope" className={inputCls} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">None (admins and the director only)</option>
            {scope && !textCols.some((c) => c.column === scope) ? <option value={scope}>{scope} (no longer a listed text column)</option> : null}
            {textCols.map((c) => <option key={c.column} value={c.column}>{c.label} ({c.column})</option>)}
          </select>
        </Field>
        <div>
          <h4 className="mb-1 text-xs font-medium">Exclusions</h4>
          <p className="mb-1 text-xs text-brand-text-muted">“Leave out rows where the column is one of” removes those rows for everyone. “Keep only rows where the column is one of” removes all the others. One value per line, up to 200 values and 20 rules.</p>
          {rules.length === 0 ? <p className="text-xs text-brand-text-muted">No exclusions.</p> : null}
          <ul className="m-0 list-none space-y-2 p-0">
            {rules.map((r, i) => (
              <li key={i} className="space-y-1.5 rounded-md border border-brand-border p-2">
                <div className="flex flex-wrap items-end gap-2">
                  <div><label htmlFor={`rc-${i}`} className="mb-0.5 block text-xs font-medium">Column</label>
                    <select id={`rc-${i}`} className={cn(inputCls, 'w-48')} value={r.column} onChange={(e) => setRule(i, { column: e.target.value })}>
                      {!r.column || !textCols.some((c) => c.column === r.column) ? <option value={r.column}>{r.column || 'Choose a column'}</option> : null}
                      {textCols.map((c) => <option key={c.column} value={c.column}>{c.label} ({c.column})</option>)}
                    </select></div>
                  <div><label htmlFor={`ro-${i}`} className="mb-0.5 block text-xs font-medium">Rows to</label>
                    <select id={`ro-${i}`} className={cn(inputCls, 'w-64')} value={r.op} onChange={(e) => setRule(i, { op: e.target.value as RowRule['op'] })}>
                      <option value="not_in">Leave out where the column is one of</option><option value="in">Keep only where the column is one of</option>
                    </select></div>
                  <label className="flex items-center gap-1.5 pb-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--brand-accent)]" checked={r.ci} onChange={(e) => setRule(i, { ci: e.target.checked })} /> Ignore case</label>
                  <button type="button" className={cn(dangerCls, 'mb-0.5')} aria-label={`Remove exclusion ${i + 1}`} onClick={() => setRules((x) => x.filter((_, k) => k !== i))}><Trash2 className="size-3.5" aria-hidden /></button>
                </div>
                <div><label htmlFor={`rv-${i}`} className="mb-0.5 block text-xs font-medium">Values (one per line)</label>
                  <textarea id={`rv-${i}`} rows={3} className={cn(inputCls, 'h-auto py-1.5')} spellCheck={false} value={r.values} onChange={(e) => setRule(i, { values: e.target.value })} /></div>
              </li>
            ))}
          </ul>
          <button type="button" className={cn(btnCls, 'mt-2')} onClick={() => setRules((x) => [...x, { column: textCols[0]?.column ?? '', op: 'not_in', values: '', ci: false }])} disabled={rules.length >= 20 || textCols.length === 0}><Plus className="size-3.5" aria-hidden /> Add exclusion</button>
        </div>
        <Field id="r-zone" label="Stored time zone" hint="The time zone the source writes its dates and times in. Used so that days and months are cut where the source cuts them. Pick the exact zone name, or UTC.">
          <input id="r-zone" className={inputCls} list="r-zones" value={zone} spellCheck={false} onChange={(e) => setZone(e.target.value)} />
          <datalist id="r-zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
        </Field>
        <button type="button" className={primaryCls} onClick={() => void saveRules()} disabled={busy}>Save rules</button>
      </section>
    </div>
  )
}
