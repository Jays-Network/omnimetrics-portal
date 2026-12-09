import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, vi } from 'vitest'
import { columnsDriver } from '@/lib/datasets/introspect'
import type { SourceColumn } from '@/lib/datasets/model'
import { driver } from '@/lib/integrations/test-connection'
import { pgPortal } from '@/lib/portal/pg'
import { datasetsContract } from '../contract/datasets-contract'
import { startWorld, type World } from './harness'
import { committedHost } from './hosts-fixture'

// NO NETWORK: the connection test, the resolver and the column reader are replaced. The "source" is a Map the contract fills.
const HOST = 'datasets.itest.invalid'
let world: World | undefined
const removeHosts: (() => Promise<void>)[] = []

beforeAll(async () => { removeHosts.push(await committedHost(HOST)) })
afterAll(async () => { for (const remove of removeHosts.splice(0)) await remove() })

datasetsContract(
  'pg',
  async () => {
    vi.stubEnv('INTEGRATION_KEYS', `itest:${randomBytes(32).toString('base64')}`)
    vi.stubEnv('DATABASE_URL_READONLY_WR', 'postgresql://nobody:nothing@localhost:5432/never')
    vi.spyOn(driver, 'resolve').mockResolvedValue(['203.0.113.10'])
    const source = new Map<string, SourceColumn[]>()
    vi.spyOn(columnsDriver, 'read').mockImplementation(async (t, r) => {
      if (t.database.includes('fail')) throw Object.assign(new Error('no'), { code: '3D000' })
      return source.get(`${r.schema}.${r.name}`) ?? []
    })
    ;(globalThis as { __omniIntegrationTests?: Map<string, number[]> }).__omniIntegrationTests?.clear()
    const w = (world = await startWorld())
    return {
      portal: pgPortal,
      director: await w.ctx(w.director),
      orgAdmin: await w.ctx(w.aAdmin),
      builder: await w.ctx(w.aBuilder),
      viewer: await w.ctx(w.aViewer),
      otherAdmin: await w.ctx(w.bAdmin, w.orgB.slug),
      otherDirector: await w.ctx(w.director, w.orgB.slug),
      actor: w.aAdmin,
      directorActor: w.director,
      host: HOST,
      setIntegrationDisabled: (id, disabled) => w.asOrg(w.orgA.id, (tx) => tx`UPDATE app_integrations SET status = ${disabled ? 'disabled' : 'active'} WHERE id = ${id} AND org_id = ${w.orgA.id}`).then(() => undefined),
      source: { set: (relation, columns) => void source.set(relation, columns) },
    }
  },
  async () => {
    await world?.close()
    world = undefined
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  },
)
