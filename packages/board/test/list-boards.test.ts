import { describe, expect, it } from 'vitest'
import { listBoards as nodeListBoards } from '../src/server/index.ts'
import { listBoards } from '../src/server/index.default.ts'
import { as, fakeMessageboard } from './messageboard.ts'

const API = 'http://localhost'

const team = () =>
  fakeMessageboard({
    slug: 'acme',
    boards: [
      { name: 'security', id: 'brd_security', members: ['u_jb'] },
      { name: 'design', id: 'brd_design' },
      { name: 'secret', id: 'brd_secret', members: ['u_someone_else'] },
    ],
  })

describe('listBoards()', () => {
  it("lists the team's boards you may use, by the names board() takes, and its default board's ID", async () => {
    const api = team()
    for (const list of [listBoards, nodeListBoards]) {
      const listed = await list({ team: 'acme', api: API, fetch: as(api, 'user:u_jb') })
      expect(listed.defaultBoardId).toBe('brd_test')
      expect(listed.boards.map((board) => [board.id, board.name])).toEqual([
        ['brd_test', 'General'],
        ['brd_security', 'security'],
        ['brd_design', 'design'],
      ])
    }
  })

  it('lists only the boards the caller may use', async () => {
    const listed = await listBoards({ team: 'acme', api: API, fetch: as(team(), 'user:u_val') })
    expect(listed.boards.map((board) => board.name)).toEqual(['General', 'design'])
  })

  it("refuses outside Node without a fetch, which has no environment to find credentials in", async () => {
    await expect(listBoards({ team: 'acme' })).rejects.toThrow('pass a fetch')
  })
})
