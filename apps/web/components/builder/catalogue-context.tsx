'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { MOCK_FIELDS, fieldById, lookupIn, type FieldDef, type FieldLookup } from '@/lib/builder/fields'
import type { CatalogueDataset } from '@/lib/datasets/model'

/**
 * The field catalogue the builder works from: the datasets and LISTED fields the signed-in role may use, loaded on the server
 * (lib/datasets `catalogue`). Hidden means gone: a hidden field is simply not here, so it answers like one that does not exist.
 * Without a provider (unit tests, /dev pages) the fallback list of lib/builder/fields.ts is used and no dataset picker shows.
 */
interface Catalogue {
  /** A catalogue was loaded (even an empty one). */
  loaded: boolean
  datasets: CatalogueDataset[]
  /** The dataset a panel really reads: its own, or the only one there is. Undefined = none chosen yet. */
  effectiveKey(key?: string): string | undefined
  fieldsFor(key?: string): FieldDef[]
  lookupFor(key?: string): FieldLookup
}

const FALLBACK: Catalogue = { loaded: false, datasets: [], effectiveKey: (k) => k, fieldsFor: () => MOCK_FIELDS, lookupFor: () => fieldById }
const Ctx = createContext<Catalogue>(FALLBACK)

export const asFieldDefs = (d: CatalogueDataset | undefined): FieldDef[] => (d ? d.fields.map((f) => ({ id: f.id, label: f.label, type: f.type })) : [])

export function CatalogueProvider({ datasets, children }: { datasets: CatalogueDataset[]; children: ReactNode }) {
  const value = useMemo<Catalogue>(() => {
    const byKey = new Map(datasets.map((d) => [d.key, d]))
    const effectiveKey = (key?: string) => key ?? (datasets.length === 1 ? datasets[0]!.key : undefined)
    const fieldsFor = (key?: string) => asFieldDefs(byKey.get(effectiveKey(key) ?? ''))
    return { loaded: true, datasets, effectiveKey, fieldsFor, lookupFor: (key) => lookupIn(fieldsFor(key)) }
  }, [datasets])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useCatalogue = (): Catalogue => useContext(Ctx)
