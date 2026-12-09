import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { BAD, badRequest, guardOrg, jsonBody, reply } from '@/lib/portal/route'
import { DatasetCreateSchema, DatasetPatchSchema, FieldPatchesSchema, type IntegrationOption } from '@/lib/datasets/model'

// Datasets: the director only (`datasets.manage`; 404 for everyone else, existence not confirmed). The bodies are
// validated here and again by the repository. Nothing in a body is SQL; rules are plain data.
type Ctx = { params: Promise<{ orgSlug: string }> }
const id = z.string().min(1).max(40)
const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), input: DatasetCreateSchema }).strict(),
  z.object({ op: z.literal('update'), id, patch: DatasetPatchSchema }).strict(),
  z.object({ op: z.literal('delete'), id }).strict(),
  z.object({ op: z.literal('fields'), id, patches: FieldPatchesSchema }).strict(),
  z.object({ op: z.literal('sync'), id }).strict(),
])

export async function GET(_req: NextRequest, { params }: Ctx) {
  const g = await guardOrg((await params).orgSlug, 'datasets.manage')
  if ('res' in g && g.res) return g.res
  const { portal, access } = g
  const datasets = await portal!.datasets.list(access!)
  if (!datasets.ok) return reply(datasets)
  // Only what the create form needs from each connection: its name and the relations it allows. No credential facts.
  const integrations = await portal!.integrations.list(access!)
  const options: IntegrationOption[] = integrations.ok ? integrations.rows.map((r) => ({ id: r.id, name: r.name, relations: r.relations, managed: r.managed })) : []
  return reply({ ok: true as const, datasets: datasets.datasets, integrations: options })
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const g = await guardOrg((await params).orgSlug, 'datasets.manage')
  if ('res' in g && g.res) return g.res
  const raw = await jsonBody(req)
  if (raw === BAD) return badRequest(req.headers.get('content-type')?.includes('application/json') ? 400 : 415)
  const b = Body.safeParse(raw)
  if (!b.success) return badRequest()
  const { portal, access } = g
  const actor = { ...g.actor!, ip: req.headers.get('x-real-ip') }
  const p = portal!.datasets
  switch (b.data.op) {
    case 'create': return reply(await p.create(access!, actor, b.data.input))
    case 'update': return reply(await p.update(access!, actor, b.data.id, b.data.patch))
    case 'delete': return reply(await p.remove(access!, actor, b.data.id))
    case 'fields': return reply(await p.updateFields(access!, actor, b.data.id, b.data.patches))
    case 'sync': return reply(await p.syncFields(access!, actor, b.data.id))
  }
}
