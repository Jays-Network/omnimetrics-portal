'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus, Trash2 } from 'lucide-react'
import type { GrantAccess } from '@omnimetrics/types'
import { Drawer, Status, api, btnCls, inputCls, primaryCls, useBusy } from '@/components/admin/ui'
import type { PersonAccessView, TargetAccessView } from '@/lib/portal/grant-logic'
import { ACCOUNT_SOURCE } from '@/lib/portal/grant-logic'
import { LEVELS, LEVEL_LABEL, addRow, addable, draftOf, isDirty, isPersonView, optionsOf, personBody, removeRow, setLevel, targetBody, type Draft } from '@/lib/portal/access-panel'

export type AccessTarget = { type: 'node'; nodeId: string } | { type: 'account' } | { type: 'person'; userId: string }

const urlOf = (orgSlug: string, t: AccessTarget) => {
  const base = `/api/portal/o/${encodeURIComponent(orgSlug)}/access`
  return t.type === 'account' ? `${base}/account` : t.type === 'node' ? `${base}/nodes/${encodeURIComponent(t.nodeId)}` : `${base}/users/${encodeURIComponent(t.userId)}`
}

/**
 * The one access editor: for a folder or dashboard, for the whole account, and for one person. The server decides
 * who may read and change; this only follows what it says (`canManage`).
 */
export function AccessPanel({ orgSlug, target }: { orgSlug: string; target: AccessTarget }) {
  const url = urlOf(orgSlug, target)
  const [view, setView] = useState<TargetAccessView | PersonAccessView | null>(null)
  const [draft, setDraft] = useState<Draft>({ rows: [], account: null })
  const [pick, setPick] = useState('')
  const [level, setNewLevel] = useState<GrantAccess>('view')
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, run] = useBusy()

  const show = useCallback((v: TargetAccessView | PersonAccessView) => {
    setView(v)
    setDraft(draftOf(v))
    setPick('')
  }, [])
  useEffect(() => {
    void api<{ view?: TargetAccessView | PersonAccessView }>(url, 'GET').then((r) => {
      if (!r.ok) setMsg({ text: r.error, error: true })
      else if (r.data.view) show(r.data.view)
    })
  }, [url, show])

  if (!view) return <Status msg={msg ?? { text: 'Loading access…' }} />

  const person = isPersonView(view)
  if (person && view.isAdmin) return <p className="text-sm">Admin: everything. An Admin of {view.orgName} needs no grants.</p>
  const canManage = person || view.canManage
  const options = addable(draft, optionsOf(view))
  const noun = person ? 'Folder or dashboard' : 'Person'

  const save = () =>
    run(async () => {
      const r = await api<{ view: TargetAccessView | PersonAccessView }>(url, 'PUT', person ? personBody(draft) : targetBody(draft))
      if (!r.ok) return setMsg({ text: r.error, error: true })
      show(r.data.view)
      setMsg({ text: 'Access saved.' })
    })

  const cell = 'py-1.5 pr-2 align-middle'
  return (
    <div className="space-y-3">
      <p className="text-xs text-brand-text-muted">
        <strong className="font-medium text-brand-text">{view.orgName} admins: everything.</strong>{' '}
        {canManage ? 'Users see only what is given here. As Admin means editing there and below, nothing else.' : 'Only an admin changes who has access.'}
      </p>

      {person ? (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          {ACCOUNT_SOURCE}
          <select aria-label={ACCOUNT_SOURCE} className={`${inputCls} w-44`} value={draft.account ?? ''} disabled={busy} onChange={(e) => setDraft({ ...draft, account: (e.target.value || null) as GrantAccess | null })}>
            <option value="">No access</option>
            {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
          </select>
        </label>
      ) : null}

      <table className="w-full text-left text-sm">
        <caption className="sr-only">{person ? `What ${view.username} was given` : `Who was given access to ${view.target.name}`}</caption>
        <thead className="text-xs uppercase tracking-wider text-brand-text-muted">
          <tr>{[noun, 'Access', ''].map((h) => <th key={h || 'remove'} scope="col" className="py-1 pr-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-brand-border">
          {draft.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row" className={`${cell} font-medium break-words`}>{r.label}</th>
              <td className={cell}>
                {canManage ? (
                  <select aria-label={`Access: ${r.label}`} className={`${inputCls} w-40`} value={r.access} disabled={busy} onChange={(e) => setDraft(setLevel(draft, r.id, e.target.value as GrantAccess))}>
                    {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                  </select>
                ) : LEVEL_LABEL[r.access]}
              </td>
              <td className={cell}>
                {canManage ? <button type="button" className={btnCls} aria-label={`Remove ${r.label}`} disabled={busy} onClick={() => setDraft(removeRow(draft, r.id))}><Trash2 className="size-3.5" aria-hidden /></button> : null}
              </td>
            </tr>
          ))}
          {draft.rows.length === 0 ? <tr><td colSpan={3} className="py-2 text-xs text-brand-text-muted">{person ? 'Nothing given on single folders or dashboards.' : 'Nobody has been given access here directly.'}</td></tr> : null}
        </tbody>
      </table>

      {!person && view.inherited.length > 0 ? (
        <section aria-label="Inherited access">
          <h3 className="text-xs font-medium uppercase tracking-wider text-brand-text-muted">Inherited (change it where it comes from)</h3>
          <ul className="m-0 list-none divide-y divide-brand-border p-0 text-sm">
            {view.inherited.map((i) => (
              <li key={i.userId} className="flex flex-wrap items-center gap-x-3 py-1">
                <span className="mr-auto font-medium">{i.active ? i.username : `${i.username} (inactive)`}</span>
                <span>{LEVEL_LABEL[i.access]}</span>
                <span className="text-xs text-brand-text-muted">{i.source}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`${noun} to add`} className={`${inputCls} w-56`} value={pick} disabled={busy || options.length === 0} onChange={(e) => setPick(e.target.value)}>
            <option value="">{options.length ? `Choose a ${person ? 'folder or dashboard' : 'person'}…` : 'Nothing left to add'}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <select aria-label="Access to give" className={`${inputCls} w-40`} value={level} disabled={busy} onChange={(e) => setNewLevel(e.target.value as GrantAccess)}>
            {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
          </select>
          <button type="button" className={btnCls} disabled={busy || !pick} onClick={() => { const o = options.find((x) => x.id === pick); if (o) setDraft(addRow(draft, o, level)); setPick('') }}>
            <Plus className="size-3.5" aria-hidden /> Add
          </button>
          <button type="button" className={`${primaryCls} ml-auto`} disabled={busy || !isDirty(draftOf(view), draft)} onClick={() => void save()}>Save access</button>
        </div>
      ) : null}
      <Status msg={msg} />
    </div>
  )
}

/** The panel in a drawer. Rendered on <body>, so the tree's sticky column cannot trap or cover it. */
export function AccessDrawer({ orgSlug, target, title, onClose }: { orgSlug: string; target: AccessTarget; title: string; onClose: () => void }) {
  return createPortal(
    <Drawer title={title} onClose={onClose}>
      <AccessPanel orgSlug={orgSlug} target={target} />
    </Drawer>,
    document.body,
  )
}
