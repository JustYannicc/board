// `@vercel/board` outside Node (a browser, say): board() with nothing that needs Node. It finds no
// credentials, team, or project in the environment, and verifies no tokens by itself, so pass `fetch`,
// an `api` that adds the credentials, or a backend (and to serve requests, `authenticate` and
// `project`); everything else runs as it does in Node.
import { vercel } from '../backend-vercel/index.default.ts'
import { elsewhere } from './backend-vercel.ts'
import { createBoard, type Board, type BoardOptions } from './board.ts'
import type { ListBoardsOptions, ListedBoards } from './exports.ts'

/**
 * The handle on a board. Without a `backend`, it's Vercel's board for the team, the one `name`
 * names: outside Node there's no environment to find credentials in, so pass a `fetch` that sends
 * them, or an `api`, a route of your app that adds them. Or pass the backend:
 * `board({ backend: http(url) })`, whose `fetch` sends the page's own session.
 */
export function board(options: BoardOptions = {}): Board {
  return createBoard(options, {
    backend: (fetch, id, api) => {
      if (!fetch && !elsewhere(api))
        throw new Error("board: pass a fetch that sends credentials Vercel's API takes, an api that adds them, or a backend: outside Node there's no environment to find them in")
      return vercel({ ...(fetch ? { fetch } : {}), ...(id ? { board: id } : {}), ...(api !== undefined ? { api } : {}) })
    },
    sync: () => import('../sync/engine.ts'),
    serving: null,
    sandbox: null,
  })
}

/**
 * The team's boards in Vercel's API that your credentials may use, and the ID of its default board
 * when you may use it. Outside Node there's no environment to find them in: pass `team`, and a
 * `fetch` that sends a token Vercel's API takes or an `api` that adds one.
 */
export function listBoards(options: ListBoardsOptions = {}): Promise<ListedBoards> {
  if (!options.fetch && !elsewhere(options.api))
    return Promise.reject(new Error("listBoards: pass a fetch that sends credentials Vercel's API takes, or an api that adds them: outside Node there's no environment to find them in"))
  return vercel(options).boards()
}

export * from './exports.ts'
