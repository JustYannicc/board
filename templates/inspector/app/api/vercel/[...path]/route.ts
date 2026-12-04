import { getVercelOidcToken } from '@vercel/oidc'
import { answered, sameOrigin, sent, target } from '../../../../lib/forward.ts'
import { OPEN, open } from '../../../../lib/gate.ts'

// The page's handle talks to Vercel's API through here: the browser holds no credential, and this
// adds the deployment's own token. Only the board's routes go on, and only for those who got past
// Deployment Protection.

const refuse = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } })

async function forward(request: Request): Promise<Response> {
  const url = target(request.url)
  if (url === null) return refuse(404, 'not_found', "This route only reaches the board's API.")
  const reading = request.method === 'GET' || request.method === 'HEAD'
  if (!reading && !sameOrigin(request)) return refuse(403, 'forbidden', "This only takes writes from this deployment's own page.")
  if (await open(request.headers.get('host'))) return refuse(403, 'forbidden', OPEN)
  const response = await fetch(url, {
    method: request.method,
    headers: sent(request, await getVercelOidcToken()),
    redirect: 'manual',
    signal: request.signal,
    ...(reading ? {} : { body: await request.arrayBuffer() }),
  })
  return new Response(response.body, { status: response.status, headers: answered(response) })
}

export { forward as DELETE, forward as GET, forward as PATCH, forward as POST, forward as PUT }
