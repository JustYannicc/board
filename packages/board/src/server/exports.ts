// What `@vercel/board` exports beside board(), the same in every build.
import type { VercelBoardListed } from './backend-vercel.ts'
export type { AsOptions, Board, BoardOptions } from './board.ts'
export type { Backend, BackendRoute, BoardBinding, Caller, Identity, InboxDelivery, ProtocolMethods, SelfCaller, Subscription, VerifiedCaller } from './backend.ts'
export type { CallerRequest, Claims } from './auth.ts'
export type { Method, Protocol } from '../api/protocol.ts'
export { HttpError } from './errors.ts'
export type { VercelBoardListed as ListedBoard } from './backend-vercel.ts'
/** What `listBoards()` takes: whose boards, and in tests or outside Node, how requests reach Vercel's API. */
export type ListBoardsOptions = {
  /** The team: its ID (`team_…`) or its slug. By default the one the environment finds: in Node, the deployment's, `VERCEL_ORG_ID`, or the linked project's. */
  team?: string
  /** Where requests for Vercel's API go, `https://api.vercel.com` by default: as `board({ api })` takes it. */
  api?: string
  /** How requests reach the API, with credentials it takes. In Node, by default, the ones `board()` finds; with `api`, the plain `fetch`. */
  fetch?: typeof fetch
}
/** The team's boards you may use, and the ID of its default board when you may use it, else null. */
export type ListedBoards = { boards: VercelBoardListed[]; defaultBoardId: string | null }
export type { Watcher, WatcherContext } from './watcher.ts'
export type { SandboxMatch, SandboxMatcher, SandboxPolicy, SandboxPolicyOptions, SandboxRule } from './sandbox.ts'
export {
  DroppedError,
  type Middleware,
  type MiddlewareContext,
  type Write,
  type WritePatch,
  type WriteSource,
} from './middleware.ts'
export {
  BoardError,
  duration,
  type ClaimedTask,
  type Filters,
  type HeldTask,
  type NewTaskOptions,
  type PostOptions,
  type ProfileOption,
  type ReplyOptions,
  type ScheduleOptions,
  type ScheduleTiming,
  type TaskInBatch,
  type TaskOptions,
  type UploadInput,
  type WaitOptions,
  type Written,
} from '../client/client.ts'
export type { Mentioned, MentionedActor } from '../contract/mentions.ts'
export { createTasksInChunks, TasksInChunksError, type TaskBatches } from '../client/chunks.ts'
export type { Attachment } from '../contract/schemas.ts'
export { block } from '../contract/blocks.ts'
export type { EventsOptions, EventsState, ExplainPrincipal } from '../client/client.ts'
export type * from '../api/routes.ts'
