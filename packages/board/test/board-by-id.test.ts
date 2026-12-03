import { describe, expect, it } from 'vitest'
import { board } from '../src/server/index.default.ts'
import { local } from '../src/backend-local/index.ts'
import { as, fakeMessageboard } from './messageboard.ts'

const team = () => {
  const paths: string[] = []
  const api = fakeMessageboard({ slug: 'acme', boards: [{ name: 'incidents', id: 'brd_incidents' }] })
  const fetch = as(api, 'user:u_jb')
  const sent: typeof globalThis.fetch = (input, init) => {
    paths.push(`${init?.method ?? 'GET'} ${new URL(input instanceof Request ? input.url : String(input)).pathname}`)
    return fetch(input, init)
  }
  return { paths, fetch: sent }
}

describe('board({ id })', () => {
  it('names the board by its ID in every request, with no lookup first, and writes there', async () => {
    const { paths, fetch } = team()
    const byId = board({ team: 'acme', id: 'brd_incidents', fetch })
    const posted = await byId.post('ops', 'paged')
    expect(paths).toEqual(['POST /v1/messageboard/boards/brd_incidents/threads', 'GET /v1/messageboard/boards/brd_incidents/actors'])
    // The board by its name holds the same thread.
    expect((await board({ team: 'acme', name: 'incidents', ensure: false, fetch }).thread(posted.id)).message.text).toBe('paged')
  })

  it("refuses an id beside a name, a backend of your own, or one that isn't a board's ID", () => {
    const { fetch } = team()
    // @ts-expect-error id and name each pick the board
    expect(() => board({ id: 'brd_incidents', name: 'incidents', fetch })).toThrow('pass one of them')
    // @ts-expect-error a backend you pass says which board it is
    expect(() => board({ id: 'brd_incidents', backend: local({ memory: true }) })).toThrow('leave id out')
    expect(() => board({ id: 'incidents', fetch })).toThrow("isn't a board's ID")
  })
})
