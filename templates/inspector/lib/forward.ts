// What `/api/vercel/*` sends on to Vercel's API with this deployment's token, and what it won't.

/** Vercel's API. */
const API = 'https://api.vercel.com'
/** Where the route is mounted: the page's handle sends `/api/vercel/v1/messageboard/…`. */
const MOUNT = '/api/vercel'
/** The board's routes: the only part of Vercel's API the deployment's token is lent for. */
const BOARD = /^\/v[12]\/messageboard(\/|$)/

/** Whether a path, decoded, has a segment that climbs (`.`, `..`) or a backslash: a server that decodes before it routes would follow it. */
function climbs(path: string): boolean {
  try {
    return /(^|\/)\.\.?(\/|$)|\\/.test(decodeURIComponent(path))
  } catch {
    return true
  }
}

/**
 * Where a request to this route goes on to, or null when that isn't one of the board's routes.
 * The path is read after the URL is resolved, so one that climbs is judged by where it lands, and
 * one that would still climb once decoded (`..%2F`) goes nowhere.
 */
export function target(requested: string): URL | null {
  const from = new URL(requested)
  if (!from.pathname.startsWith(`${MOUNT}/`)) return null
  const path = from.pathname.slice(MOUNT.length)
  if (climbs(path)) return null
  const to = new URL(`${API}${path}${from.search}`)
  return to.origin === API && BOARD.test(to.pathname) ? to : null
}

/**
 * Whether a write comes from this deployment's own page: the browser says where a request came
 * from (`Origin`, and `Sec-Fetch-Site` where it sends it), and another site's page can't make it
 * say this one. Deployment Protection's cookie goes along with any request to the deployment, so
 * without this a page elsewhere could make a signed-in teammate's browser post.
 */
export function sameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return false
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** What a request says of who writes and what it holds: all the board's handle sends beside its credential, which is the route's to add. */
const SENT = ['content-type', 'if-none-match', 'x-board-profile', 'x-board-avatar', 'x-board-can']
/** What an answer says that the handle reads. */
const ANSWERED = ['content-type', 'etag', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']

const only = (headers: Headers, names: readonly string[]) => new Headers(names.flatMap((name) => (headers.has(name) ? [[name, headers.get(name)!] as [string, string]] : [])))

/** The headers that go on with a request, with the deployment's token as its credential. */
export function sent(request: Request, token: string): Headers {
  const headers = only(request.headers, SENT)
  headers.set('authorization', `Bearer ${token}`)
  return headers
}

/** The headers of the API's answer that go back to the page. */
export const answered = (response: Response): Headers => only(response.headers, ANSWERED)
