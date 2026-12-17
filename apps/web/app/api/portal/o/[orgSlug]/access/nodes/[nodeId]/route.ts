import { NextResponse, type NextRequest } from 'next/server'
import { ADMINS_ONLY, TargetGrantsSchema } from '@/lib/portal/grant-logic'
import { isOrgAdmin } from '@/lib/portal/access-rule'
import { BAD, badRequest, guardOrg, jsonBody, reply } from '@/lib/portal/route'

// Access to one folder or dashboard. Reading needs edit access on it; writing needs an Admin or the developer.
type Ctx = { params: Promise<{ orgSlug: string; nodeId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { orgSlug, nodeId } = await params
  const g = await guardOrg(orgSlug, 'dashboards.view')
  if ('res' in g && g.res) return g.res
  return reply(await g.portal!.access.node(g.access!, nodeId))
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { orgSlug, nodeId } = await params
  const g = await guardOrg(orgSlug, 'dashboards.view')
  if ('res' in g && g.res) return g.res
  if (!isOrgAdmin(g.access!)) return NextResponse.json({ error: ADMINS_ONLY }, { status: 403 })
  const raw = await jsonBody(req)
  if (raw === BAD) return badRequest(req.headers.get('content-type')?.includes('application/json') ? 400 : 415)
  const body = TargetGrantsSchema.safeParse(raw)
  if (!body.success) return badRequest()
  return reply(await g.portal!.access.setNode(g.access!, { ...g.actor!, ip: req.headers.get('x-real-ip') }, nodeId, body.data))
}
