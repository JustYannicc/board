import { http } from '../backend-http/index.default.ts'
import type { ProfileOption } from '../client/client.ts'
import { board, type Board } from '../server/index.default.ts'

// What the page `vb inspect` and `@vercel/board/inspect` serve gives its `<App>`. Everything in
// `inspector/` is an app's own code on `@vercel/board`; this is the part an app of yours writes for
// itself: where its handle comes from. Here the board is behind a proxy this page's server runs, which
// keeps the credentials, so the handle reaches it with `http()`: internal, and the one thing here an
// app of yours can't import. Yours is `board({ team, fetch })`.

const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? ''

/**
 * The handle the page acts through, as the profile its server started as; the path it's served under
 * (`''` from `vb inspect`, `/board` where an app mounts it there); and whether the handle is an app's,
 * which every visitor shares. Its server says each in a `<meta>` of the page.
 */
export function entry(): { team: Board; base: string; shared: boolean } {
  const base = meta('inspect-base')
  // You, as no profile. Its `fetch` sends the page's credential for the proxy: a token only this run's page has.
  const yourself = board({
    backend: http(`${location.origin}${base}/board`, {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers)
        headers.set('x-inspect-token', meta('inspect-token'))
        return fetch(input, { ...init, headers })
      },
    }),
  })
  // The profile `vb inspect` started as (`--as claude`), which the page is told beside its token.
  let started: ProfileOption = null
  try {
    started = JSON.parse(meta('inspect-profile') || 'null') as ProfileOption
  } catch {}
  return { team: started === null ? yourself : yourself.as(started), base, shared: meta('inspect-named') === '1' }
}
