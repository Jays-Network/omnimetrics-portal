import { type NextRequest } from 'next/server'
import { PersonGrantsSchema } from '@/lib/portal/grant-logic'
import { BAD, badRequest, guardOrg, jsonBody, reply } from '@/lib/portal/route'

// One person's grants. Admins and the developer only (404 for everyone else, and for a non-member).
type Ctx = { params: Promise<{ orgSlug: string; userId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { orgSlug, userId } = await params
  const g = await guardOrg(orgSlug, 'admin.view')
  if ('res' in g && g.res) return g.res
  return reply(await g.portal!.access.person(g.access!, userId))
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { orgSlug, userId } = await params
  const g = await guardOrg(orgSlug, 'admin.view')
  if ('res' in g && g.res) return g.res
  const raw = await jsonBody(req)
  if (raw === BAD) return badRequest(req.headers.get('content-type')?.includes('application/json') ? 400 : 415)
  const body = PersonGrantsSchema.safeParse(raw)
  if (!body.success) return badRequest()
  return reply(await g.portal!.access.setPerson(g.access!, { ...g.actor!, ip: req.headers.get('x-real-ip') }, userId, body.data))
}
