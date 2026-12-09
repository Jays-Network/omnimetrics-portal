import { type NextRequest } from 'next/server'
import { badRequest, guardOrg, reply } from '@/lib/portal/route'

// The field catalogue for the builder: only the datasets and LISTED fields the caller's role may use (hidden means gone).
// Any role that can view dashboards may ask, and only ever receives its own filtered view.
type Ctx = { params: Promise<{ orgSlug: string }> }

export async function GET(req: NextRequest, { params }: Ctx) {
  const g = await guardOrg((await params).orgSlug, 'dashboards.view')
  if ('res' in g && g.res) return g.res
  const { portal, access } = g
  const one = req.nextUrl.searchParams.get('dataset')
  if (one === null) return reply(await portal!.datasets.catalogue(access!))
  if (one.length === 0 || one.length > 40) return badRequest()
  return reply(await portal!.datasets.catalogueFor(access!, one))
}
