// `@vercel/board` in Node: board() finds the board the environment points at, and can serve it: it
// verifies the OIDC tokens made out to it, and knows its own Vercel project.
import { http } from '../backend-http/index.ts'
import { vercel } from '../backend-vercel/index.ts'
import { sandboxHeaders } from '../client/node.ts'
import { createBoard, type Board, type BoardOptions } from './board.ts'
import type { ListBoardsOptions, ListedBoards } from './exports.ts'

/**
 * The handle on a board. Without a `backend`, it's Vercel's board for your team, the one `name`
 * names, reached with the credentials the Vercel CLI or the deployment has (or `fetch`'s). With
 * `BOARD_URL` set, it's the board at that URL instead: `vb serve`'s, say.
 */
export function board(options: BoardOptions = {}): Board {
  return createBoard(options, {
    backend: (fetch, id, api) => (process.env.BOARD_URL?.trim() ? http() : vercel({ ...(fetch ? { fetch } : {}), ...(id ? { board: id } : {}), ...(api !== undefined ? { api } : {}) })),
    sync: () => import('../sync/engine.ts'),
    serving: () => import('./serving.ts'),
    sandbox: (url, token) => sandboxHeaders(url, url, token),
  })
}

/**
 * The team's boards in Vercel's API that your credentials may use, every page of them, and the ID
 * of its default board when you may use it: what `vb list` lists. `team` is a team's ID (`team_…`)
 * or slug, by default the one the environment finds, and the credentials are the ones `board()`
 * finds. Pass a board's `name` to `board()` to use one. `BOARD_URL` names a board of its own, with
 * no team's boards to list, so it doesn't change what this lists.
 */
export function listBoards(options: ListBoardsOptions = {}): Promise<ListedBoards> {
  return vercel(options).boards()
}

export * from './exports.ts'
