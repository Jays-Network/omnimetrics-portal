import { type NextRequest } from 'next/server'
import { TargetGrantsSchema } from '@/lib/portal/grant-logic'
import { BAD, badRequest, guardOrg, jsonBody, reply } from '@/lib/portal/route'

// Account-wide grants. Admins and the developer only (404 for everyone else).
type Ctx = { params: Promise<{ orgSlug: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const g = await guardOrg((await params).orgSlug, 'admin.view')
  if ('res' in g && g.res) return g.res
  return reply(await g.portal!.access.account(g.access!))
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const g = await guardOrg((await params).orgSlug, 'admin.view')
  if ('res' in g && g.res) return g.res
  const raw = await jsonBody(req)
  if (raw === BAD) return badRequest(req.headers.get('content-type')?.includes('application/json') ? 400 : 415)
  const body = TargetGrantsSchema.safeParse(raw)
  if (!body.success) return badRequest()
  return reply(await g.portal!.access.setAccount(g.access!, { ...g.actor!, ip: req.headers.get('x-real-ip') }, body.data))
}
