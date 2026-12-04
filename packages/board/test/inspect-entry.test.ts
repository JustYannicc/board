import { beforeAll, describe, expect, it, vi } from 'vitest'

// The entry of the page `vb inspect` serves: the handle it gives the page, from what the page's
// server wrote in its `<meta>`s. What the proxy gets is the contract: where, with which token, as whom.

const metas: Record<string, string> = {
  'inspect-token': 'only-this-run',
  'inspect-base': '/board',
  'inspect-profile': JSON.stringify({ name: 'claude', avatar: 'https://example.com/claude.png' }),
  'inspect-named': '1',
}
const asked: { url: string; token: string | null; profile: string | null }[] = []

let entry: typeof import('../src/inspect/entry.ts').entry

beforeAll(async () => {
  vi.stubGlobal('document', { querySelector: (selector: string) => ({ content: metas[/name="([^"]+)"/.exec(selector)?.[1] ?? ''] ?? '' }) })
  vi.stubGlobal('location', { origin: 'https://app.example' })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    asked.push({ url: request.url, token: request.headers.get('x-inspect-token'), profile: request.headers.get('x-board-profile') })
    return Response.json({ actor: 'vercel:project:prj_1+claude', principal: 'vercel:project:prj_1', kind: 'deployment', handle: 'app/claude', name: 'claude', avatar: null, profile: 'claude', expiresAt: null, can: {} })
  })
  ;({ entry } = await import('../src/inspect/entry.ts'))
})

describe("the inspector's entry", () => {
  it("reaches the board through its server's proxy, with the page's token, as the profile it started as", async () => {
    const { team, base, shared } = entry()
    expect({ base, shared }).toEqual({ base: '/board', shared: true })
    await team.me()
    expect(asked.at(-1)).toMatchObject({ url: 'https://app.example/board/board/me', token: 'only-this-run' })
    expect(asked.at(-1)!.profile).toContain('claude')
    // And as no profile, where the page asks for that: the proxy takes a request that names none as its own.
    await team.as(null).me()
    expect(asked.at(-1)).toEqual({ url: 'https://app.example/board/board/me', token: 'only-this-run', profile: null })
  })

  it('is yours alone, at the root, when its server says nothing more', async () => {
    for (const name of ['inspect-base', 'inspect-profile', 'inspect-named']) delete metas[name]
    const { team, base, shared } = entry()
    expect({ base, shared }).toEqual({ base: '', shared: false })
    await team.me()
    expect(asked.at(-1)).toEqual({ url: 'https://app.example/board/me', token: 'only-this-run', profile: null })
  })
})
