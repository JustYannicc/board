import { afterEach, describe, expect, it, vi } from 'vitest'
import { local } from '../src/backend-local/index.ts'
import { board as nodeBoard } from '../src/server/index.ts'
import { board, listBoards } from '../src/server/index.default.ts'
import { fakeMessageboard } from './messageboard.ts'

// `board({ api })`: requests for Vercel's API go to a route of an app, which adds the credential.

const APP = 'https://app.example'

/**
 * An app with a route at `/api/vercel`, as whatever calls it sees it: the route adds a credential
 * of the app's and passes the request on to Vercel's API, the fake here. Anything else the app
 * answers itself, and a request that brings a credential of its own it refuses.
 */
const app = () => {
  const api = fakeMessageboard({ slug: 'acme', boards: [{ name: 'incidents', id: 'brd_incidents' }] })
  const reached: string[] = []
  /** The credential each request brought, or null. */
  const brought: (string | null)[] = []
  const route: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    reached.push(`${request.method} ${url.origin}${url.pathname}${url.search}`)
    brought.push(request.headers.get('authorization'))
    if (url.origin !== APP || !url.pathname.startsWith('/api/vercel/')) return new Response('no such route', { status: 404 })
    if (request.headers.has('authorization')) return new Response('the route adds the credential', { status: 400 })
    const headers = new Headers(request.headers)
    headers.set('authorization', 'Bearer user:u_jb')
    return api.fetch(`https://api.vercel.com${url.pathname.slice('/api/vercel'.length)}${url.search}`, {
      method: request.method,
      headers,
      ...(request.method === 'GET' ? {} : { body: await request.text() }),
    })
  }
  return { api, reached, brought, route }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('board({ api })', () => {
  it.each([
    ['outside Node', board],
    ['in Node', nodeBoard],
  ])("sends each request to the route at that URL, its path and query after it, as who the route's credential says: %s", async (_, make) => {
    vi.stubEnv('BOARD_URL', '')
    const { api, reached, route } = app()
    const team = make({ team: 'acme', name: 'incidents', ensure: false, api: `${APP}/api/vercel/`, fetch: route })
    expect((await team.post('ops', 'paged')).by.principal).toBe('vercel:user:u_jb')
    expect(reached[0]).toBe(`POST ${APP}/api/vercel/v1/messageboard/boards/incidents/threads?slug=acme`)
    // A task's routes are the API's version 2, after the same address.
    await team.tasks.create('ops', 'rotate the key')
    expect(reached).toContain(`POST ${APP}/api/vercel/v2/messageboard/boards/incidents/tasks?slug=acme`)
    // Nothing went anywhere else, and Vercel's API got what the handle asked.
    expect(reached.filter((request) => !request.includes(` ${APP}/api/vercel/v`))).toEqual([])
    expect(api.requests).toEqual(expect.arrayContaining(['POST /boards/incidents/threads', 'POST /v2/boards/incidents/tasks']))
  })

  it("in a page, takes the route by its path in the page's own app, and reaches it by the page's own fetch", async () => {
    const { reached, route } = app()
    vi.stubGlobal('location', { origin: APP })
    vi.stubGlobal('fetch', route)
    const team = board({ team: 'acme', name: 'incidents', ensure: false, api: '/api/vercel' })
    expect((await team.post('ops', 'from a page')).by.principal).toBe('vercel:user:u_jb')
    expect(reached[0]).toBe(`POST ${APP}/api/vercel/v1/messageboard/boards/incidents/threads?slug=acme`)
    // The team's boards, the same way.
    const listed = await listBoards({ team: 'acme', api: '/api/vercel' })
    expect(listed.boards.map((one) => one.name)).toEqual(['General', 'incidents'])
  })

  it("in Node, sends the route none of the credentials it finds there: those go to Vercel's own API alone", async () => {
    vi.stubEnv('BOARD_URL', '')
    vi.stubEnv('BOARD_TOKEN', 'a-token-for-vercels-api')
    const { reached, brought, route } = app()
    vi.stubGlobal('fetch', route)
    // With no api, the token goes with the request, to Vercel's API.
    await expect(nodeBoard({ team: 'acme', name: 'incidents', ensure: false }).post('ops', 'from a script')).rejects.toThrow()
    expect([reached[0], brought[0]]).toEqual(['POST https://api.vercel.com/v1/messageboard/boards/incidents/threads?slug=acme', 'Bearer a-token-for-vercels-api'])
    // Vercel's API by its own address is the same as none.
    await expect(nodeBoard({ team: 'acme', name: 'incidents', ensure: false, api: 'https://api.vercel.com/' }).post('ops', 'from a script')).rejects.toThrow()
    expect([reached.at(-1), brought.at(-1)]).toEqual(['POST https://api.vercel.com/v1/messageboard/boards/incidents/threads?slug=acme', 'Bearer a-token-for-vercels-api'])
    // With a route, the request brings none: the route adds its own, and that's who posts.
    const sent = reached.length
    expect((await nodeBoard({ team: 'acme', name: 'incidents', ensure: false, api: `${APP}/api/vercel` }).post('ops', 'from a script')).by.principal).toBe('vercel:user:u_jb')
    expect(reached[sent]).toBe(`POST ${APP}/api/vercel/v1/messageboard/boards/incidents/threads?slug=acme`)
    expect(brought.slice(sent)).toEqual(brought.slice(sent).map(() => null))
    // Nor does a sandbox get a deployment's own token for that address: its policy takes one it's passed.
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const oidc = `${part({ alg: 'none' })}.${part({ owner_id: 'team_test', exp: Math.floor(Date.now() / 1000) + 3600 })}.`
    for (const [key, set] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_OIDC_TOKEN: oidc })) vi.stubEnv(key, set)
    const deployed = nodeBoard({ team: 'acme', name: 'incidents', ensure: false, api: `${APP}/api/vercel` })
    await expect(deployed.as('fixer').sandboxPolicy()).rejects.toMatchObject({ code: 'no_token', message: expect.stringContaining(`to hand a sandbox for ${APP}/api/vercel/v1/messageboard/boards/brd_incidents`) })
    const policy = await deployed.as('fixer').sandboxPolicy({ token: 'a-token-of-the-sandbox' })
    expect(JSON.stringify(policy)).toContain('a-token-of-the-sandbox')
    expect(JSON.stringify(policy)).not.toContain(oidc)
    expect(brought.slice(sent)).toEqual(brought.slice(sent).map(() => null))
  })

  it("is made where there's no page, as a page that renders on a server makes it, and only its requests fail there", async () => {
    vi.stubEnv('BOARD_URL', '')
    const { reached, route } = app()
    for (const make of [board, nodeBoard]) {
      const team = make({ team: 'acme', name: 'incidents', ensure: false, api: '/api/vercel', fetch: route })
      await expect(team.post('ops', 'from a server')).rejects.toMatchObject({ code: 'no_page', message: "api is /api/vercel, a path in a page's own app, and there's no page here.", hint: "Pass the route's URL, or make the request from the page." })
    }
    expect(reached).toEqual([])
  })

  it("refuses an address that isn't https or a path, one with a query, and one beside a backend of your own", () => {
    const { route } = app()
    for (const api of ['http://app.example/api/vercel', 'app.example/api/vercel', '//app.example/api/vercel', 'ftp://app.example'])
      expect(() => board({ team: 'acme', api, fetch: route }), api).toThrow("isn't where Vercel's API is")
    for (const api of ['/api/vercel?team=acme', `${APP}/api/vercel#v1`]) expect(() => board({ team: 'acme', api, fetch: route }), api).toThrow('has a query or a fragment')
    // @ts-expect-error a backend you pass says where its board is
    expect(() => board({ api: '/api/vercel', backend: local({ memory: true }) })).toThrow('leave api out')
    // A board on your machine, as `next dev` serves the route.
    expect(() => board({ team: 'acme', api: 'http://localhost:3000/api/vercel', fetch: route })).not.toThrow()
    // Outside Node, with neither a fetch nor a route, nothing would add credentials: Vercel's API by its own address is no route.
    expect(() => board({ team: 'acme' })).toThrow('pass a fetch')
    expect(() => board({ team: 'acme', api: 'https://api.vercel.com' })).toThrow('pass a fetch')
  })
})
