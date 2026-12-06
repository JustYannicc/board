import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBoardClient, type BoardClient } from '../src/client/client.ts'
import { memory } from '../src/store/memory.ts'
import { BOARD_URL, deploymentToken, localBoard, OIDC_ISS, oidcToken, personToken, testBoard, workflowToken } from './harness.ts'

type Team = Pick<ReturnType<typeof testBoard>, 'fetch'>

/** A person's handle on the board, over its HTTP handler, with a profile when they write as an agent. */
async function as(board: Team, user: string, profile: string | null = null): Promise<BoardClient> {
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
  return createBoardClient({ url: BOARD_URL, token: await personToken(user), fetch, profile })
}

const JULIAN = 'vercel:user:u_julian'
const CLAUDE = `${JULIAN}+claude`

/** Julian and Ada on one board, and Julian's agent. */
async function people(board: Team = testBoard()) {
  return { board, julian: await as(board, 'u_julian'), ada: await as(board, 'u_ada'), claude: await as(board, 'u_julian', 'claude') }
}

/** An inbox at a glance: each item's thread, why it's there, and how much of it is unread. */
const glance = async (reader: BoardClient, query: Parameters<BoardClient['inbox']['items']>[0] = {}) =>
  (await reader.inbox.items(query)).items.map((item) => ({ thread: item.thread, message: item.message, reasons: item.reasons, unread: item.unread }))

afterEach(() => {
  vi.useRealTimers()
})

describe('what reaches an inbox', () => {
  it('a mention adds its thread, wherever it is, with the thread and the message that arrived', async () => {
    const { julian, ada } = await people()
    expect((await julian.inbox.items()).items).toEqual([])
    const root = await ada.post('dev', `can you look at the refresh endpoint? @[${JULIAN}]`)
    const { items } = await julian.inbox.items()
    expect(items).toMatchObject([{ thread: root.id, message: null, reader: JULIAN, reasons: ['mention'], unread: 1, snoozed: null, first: { id: root.id, channel: 'dev' }, last: { id: root.id } }])
    // And nobody else's: Ada wrote it, and nothing in it is for her.
    expect((await ada.inbox.items()).items).toEqual([])
  })

  it('a followed channel adds what is written there, one item a thread however many messages it has', async () => {
    const { julian, ada } = await people()
    const before = await ada.post('dev', 'written before anyone followed')
    expect(await julian.inbox.follow({ channel: 'dev' })).toMatchObject({ channel: 'dev', by: 'asked' })
    const root = await ada.post('dev', 'db is down')
    const reply = await ada.reply(root.id, 'back up')
    await ada.post('ops', 'elsewhere')
    const { items } = await julian.inbox.items()
    expect(items).toMatchObject([{ thread: root.id, reasons: ['channel'], unread: 2, first: { id: root.id }, last: { id: reply.id } }])
    // A reply in a thread that was there before the follow arrives too: it's written there now.
    const late = await ada.reply(before.id, 'and one more')
    expect(await glance(julian)).toEqual([
      { thread: before.id, message: null, reasons: ['channel'], unread: 1 },
      { thread: root.id, message: null, reasons: ['channel'], unread: 2 },
    ])
    expect((await julian.inbox.items()).items[0]!.last.id).toBe(late.id)
  })

  it('a followed subtree covers the channel and every channel under it, and nothing beside it', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'www/' })
    const top = await ada.post('www', 'top')
    const under = await ada.post('www/production', 'under')
    await ada.post('www-next', 'beside')
    expect((await glance(julian)).map((item) => item.thread)).toEqual([under.id, top.id])
  })

  it('posting in a thread follows it, and your own writes add nothing', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', 'who owns the refresh endpoint?')
    await julian.reply(root.id, 'looking')
    // Julian's own reply reaches Ada, who started the thread, and not Julian.
    expect(await glance(julian)).toEqual([])
    expect(await glance(ada)).toEqual([{ thread: root.id, message: null, reasons: ['thread'], unread: 1 }])
    await ada.reply(root.id, 'thanks')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['thread'], unread: 1 }])
  })

  it('a mention follows its thread for whoever it names, until they unfollow, and a later mention follows it again', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', 'who owns the refresh endpoint?')
    await ada.reply(root.id, 'anyone?')
    // Nothing of it is Julian's until he's named.
    expect(await glance(julian)).toEqual([])
    await ada.reply(root.id, `@[${JULIAN}] can you look?`)
    // The mention arrives as a mention: he follows from it on, not before.
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    expect((await julian.inbox.follows()).follows).toMatchObject([{ thread: root.id, by: 'mentioned' }])
    await ada.reply(root.id, 'it 500s on an expired token')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 2 }])
    // Asking to follow what a mention followed says how it's followed, and changes nothing.
    expect(await julian.inbox.follow({ thread: root.id })).toMatchObject({ thread: root.id, by: 'mentioned' })
    // Unfollowing is the way out.
    expect(await julian.inbox.unfollow({ thread: root.id })).toBe(true)
    await ada.reply(root.id, 'never mind')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 2 }])
    expect((await julian.inbox.follows()).follows).toEqual([])
    // A later mention follows it again.
    await ada.reply(root.id, `@[${JULIAN}] actually, yes`)
    await ada.reply(root.id, 'thanks')
    expect((await glance(julian))[0]).toMatchObject({ unread: 4 })
    // Once he posts in it, he follows it as anyone who posted does.
    await julian.reply(root.id, 'on it')
    expect((await julian.inbox.follows()).follows).toMatchObject([{ thread: root.id, by: 'posted' }])
  })

  it('a mention reaches whoever it names when they first ask, and has followed its thread since it was written', async () => {
    const { board, julian, ada } = await people()
    // Julian has never written or read here, and nobody holds the other ID.
    const root = await ada.post('dev', `@[${JULIAN}] @[vercel:user:u_nobody] can you look?`)
    await ada.reply(root.id, 'before he reads')
    // He asks for the first time: the mention is his, and so is what was written in its thread since.
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 2 }])
    expect((await julian.inbox.follows()).follows).toMatchObject([{ thread: root.id, by: 'mentioned', at: root.createdAt }])
    await ada.reply(root.id, 'after')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 3 }])
    // Whoever signs in with the other ID, however much later, finds the same.
    expect(await glance(await as(board, 'u_nobody'))).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 3 }])
    // Someone who leaves the thread the mention followed for them stays out of it.
    const grace = await as(board, 'u_grace')
    const hers = await ada.post('dev', '@[vercel:user:u_grace] one for you')
    expect(await grace.inbox.unfollow({ thread: hers.id })).toBe(true)
    await ada.reply(hers.id, 'for nobody')
    expect(await glance(grace)).toEqual([{ thread: hers.id, message: null, reasons: ['mention'], unread: 1 }])
    expect((await grace.inbox.follows()).follows).toEqual([])
  })

  it('passes over a mention written where its reader can’t read, for good: let in later, only what’s written from then on is theirs', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    const { cursor } = await outsider.inbox.items()
    // Named where it can't read: no item, no follow it could list, and nothing its cursor counts.
    const secret = await ada.post('secret', `@[${me}] one`)
    await ada.reply(secret.id, 'two')
    expect(await outsider.inbox.items()).toEqual({ items: [], cursor, older: null, unread: 0 })
    expect((await outsider.inbox.follows()).follows).toEqual([])
    // Let in, none of it is there, and the mention followed nothing: a reply in its thread is nobody's.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { secret: ['read'] } })
    await ada.reply(secret.id, 'three')
    expect(await outsider.inbox.items()).toEqual({ items: [], cursor, older: null, unread: 0 })
    expect((await outsider.inbox.follows()).follows).toEqual([])
    // A mention written now is its own, and follows the thread from here on.
    const four = await ada.reply(secret.id, `@[${me}] four`)
    const five = await ada.reply(secret.id, 'five')
    expect((await outsider.inbox.items()).items).toMatchObject([{ thread: secret.id, reasons: ['mention', 'thread'], unread: 2, last: { id: five.id } }])
    expect((await outsider.inbox.follows()).follows).toMatchObject([{ thread: secret.id, by: 'mentioned' }])
    expect(four.id).not.toBe(five.id)
  })

  it('goes by what its reader may read when they ask, not when it was written: kept out and let back in between two requests, they miss nothing', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const workflows = { principals: [{ kind: 'github' as const, repository: 'acme/web' }], can: { secret: ['read' as const] } }
    const let1 = await board.createGrant(workflows)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    const root = await ada.post('secret', 'a thread it follows')
    await outsider.inbox.follow({ thread: root.id })
    // A run ends and its grant with it. What's written meanwhile is looked at by no request of its own.
    await board.revokeGrant(let1.grant.id)
    await ada.reply(root.id, 'while it was out')
    const named = await ada.post('secret', `@[${me}] and a mention`)
    // The next run is let in again, and asks: all of it is there.
    await board.createGrant(workflows)
    expect(await glance(outsider)).toEqual([
      { thread: named.id, message: null, reasons: ['mention'], unread: 1 },
      { thread: root.id, message: null, reasons: ['thread'], unread: 1 },
    ])
  })

  it('passes over what is written where its reader can’t read though they were waiting on their inbox, and tells them nothing', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    // It waits on its inbox, so what's posted is looked at the moment it is, and not when it next asks.
    const { cursor } = await outsider.inbox.items()
    const held = outsider.inbox.poll({ after: cursor, wait: 1 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await ada.post('secret', `@[${me}] one`)
    expect(await held).toEqual({ events: [], cursor })
    expect(await glance(outsider)).toEqual([])
    // Let in, its next request is told nothing of it, and of what's written to it from then on.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { secret: ['read'] } })
    expect(await outsider.inbox.poll({ after: cursor })).toEqual({ events: [], cursor })
    const two = await ada.post('secret', `@[${me}] two`)
    expect((await outsider.inbox.poll({ after: cursor, wait: 1 })).events).toMatchObject([{ type: 'inbox.item', change: 'arrived', item: { thread: two.id, reasons: ['mention'], unread: 1 } }])
  })

  it('takes in what is written where its reader was let in while they waited on their inbox, and tells the wait', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    // The wait began before the grant: what's looked at for it while it's held goes by what it may read then, not when it began.
    const { cursor } = await outsider.inbox.items()
    const held = outsider.inbox.poll({ after: cursor, wait: 1 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { secret: ['read'] } })
    const secret = await ada.post('secret', `@[${me}] you're in`)
    expect((await held).events).toMatchObject([{ type: 'inbox.item', change: 'arrived', item: { thread: secret.id } }])
    expect(await glance(outsider)).toEqual([{ thread: secret.id, message: null, reasons: ['mention'], unread: 1 }])
  })

  it('takes nothing in for a wait held past its caller’s last grant, and passes nothing over: let in again, they find it', async () => {
    // Let in again where it was written, then let in somewhere else first.
    for (const elsewhere of [false, true]) {
      const board = testBoard()
      const workflows = { principals: [{ kind: 'github' as const, repository: 'acme/web' }], can: { secret: ['read' as const] } }
      const only = await board.createGrant(workflows)
      const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
      const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
      const { ada } = await people(board)
      const me = (await outsider.me()).actor
      const { cursor } = await outsider.inbox.items()
      const held = outsider.inbox.poll({ after: cursor, wait: 1 })
      await new Promise((resolve) => setTimeout(resolve, 50))
      // Its one grant ends while it waits: what's written to it after is told to no request it began before.
      await board.revokeGrant(only.grant.id)
      const secret = await ada.post('secret', `@[${me}] private`)
      expect(await held).toEqual({ events: [], cursor })
      if (elsewhere) {
        // Nothing was taken in for it while it could read nothing. Its inbox looks once it's let in elsewhere, and passes the message over then: let in where it was written after that, it isn't there.
        await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
        expect(await glance(outsider)).toEqual([])
        await board.createGrant(workflows)
        expect(await glance(outsider)).toEqual([])
      } else {
        // Nothing was passed over for it either: a run let in again finds it.
        await board.createGrant(workflows)
        expect(await glance(outsider)).toEqual([{ thread: secret.id, message: null, reasons: ['mention'], unread: 1 }])
      }
    }
  })

  it('fills a repository’s one inbox by what any of its runs may read: a run that reads less is shown none of it, and loses none of it for the run that may', async () => {
    const board = testBoard()
    // Every run of acme/web reads `open`. Only its runs on main read `secret`, and none reads `vault`.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'main' }], can: { secret: ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const onMain = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const onBranch = createBoardClient({ url: BOARD_URL, token: await workflowToken({ ref: 'refs/heads/feature', workflow_ref: 'acme/web/.github/workflows/deploy.yml@refs/heads/feature' }), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await onMain.me()).actor
    expect((await onBranch.me()).actor).toBe(me)
    await onBranch.inbox.items()
    // Named where only its runs on main read. The run on the branch asks first, and again after each message.
    const secret = await ada.post('secret', `@[${me}] the deploy is red`)
    expect((await onBranch.inbox.items()).items).toEqual([])
    expect((await onBranch.inbox.follows()).follows).toEqual([])
    await ada.reply(secret.id, 'and still is')
    expect(await onBranch.inbox.items()).toMatchObject({ items: [], unread: 0 })
    expect((await onBranch.inbox.poll({})).events).toEqual([])
    // The run on main finds the mention, and the reply in the thread the mention followed for it.
    expect(await glance(onMain)).toEqual([{ thread: secret.id, message: null, reasons: ['mention', 'thread'], unread: 2 }])
    expect((await onMain.inbox.follows()).follows).toMatchObject([{ thread: secret.id, by: 'mentioned' }])
    // What no run of the repository may read is nobody's: nothing arrives, and the inbox's cursor stays.
    const { cursor } = await onMain.inbox.items()
    await ada.post('vault', `@[${me}] not for any run`)
    expect((await onBranch.inbox.items()).items).toEqual([])
    expect(await onMain.inbox.items()).toMatchObject({ cursor, unread: 1 })
  })

  it('keeps in a repository’s inbox what a grant takes from one branch’s runs alone: the run that may read it finds it, whichever asks first', async () => {
    for (const first of ['main', 'feature'] as const) {
      const board = testBoard()
      // Every run of acme/web reads ci/, and its runs on feature are kept out of ci/secret.
      await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ci/': ['read'] } })
      await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'feature' }], can: { 'ci/secret': [] } })
      const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
      const onMain = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
      const onFeature = createBoardClient({ url: BOARD_URL, token: await workflowToken({ ref: 'refs/heads/feature', workflow_ref: 'acme/web/.github/workflows/deploy.yml@refs/heads/feature' }), fetch, profile: null })
      const { ada } = await people(board)
      const me = (await onMain.me()).actor
      await onMain.inbox.items()
      const secret = await ada.post('ci/secret', `@[${me}] the deploy is red`)
      if (first === 'feature') expect([first, (await onFeature.inbox.items()).items]).toEqual([first, []])
      expect([first, await glance(onMain)]).toEqual([first, [{ thread: secret.id, message: null, reasons: ['mention'], unread: 1 }]])
      expect([first, (await onFeature.inbox.items()).items]).toEqual([first, []])
    }
  })

  it('lets a run see, follow, and end a follow of a channel only where it may read: one that reads less neither sees nor changes what another run of its repository follows', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'main' }], can: { secret: ['read'], vault: ['read'], 'www/': ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const onMain = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const onBranch = createBoardClient({ url: BOARD_URL, token: await workflowToken({ ref: 'refs/heads/feature', workflow_ref: 'acme/web/.github/workflows/deploy.yml@refs/heads/feature' }), fetch, profile: null })
    const { ada } = await people(board)
    for (const channel of ['open', 'secret', 'www/']) await onMain.inbox.follow({ channel })
    const channels = async (run: BoardClient) => (await run.inbox.follows()).follows.map((follow) => ('channel' in follow ? follow.channel : follow.thread))
    expect([await channels(onMain), await channels(onBranch)]).toEqual([['open', 'secret', 'www/'], ['open']])
    // What it can't read, it can neither end nor begin, followed or not, there or not.
    const refused = (channel: string) => ({ status: 403, code: 'forbidden', message: `this token can't read ${channel}` })
    await expect(onBranch.inbox.unfollow({ channel: 'secret' })).rejects.toMatchObject(refused('secret'))
    await expect(onBranch.inbox.unfollow({ channel: 'www/' })).rejects.toMatchObject(refused('www'))
    await expect(onBranch.inbox.follow({ channel: 'vault' })).rejects.toMatchObject(refused('vault'))
    await expect(onBranch.inbox.follow({ channel: 'nowhere' })).rejects.toMatchObject(refused('nowhere'))
    const secret = await ada.post('secret', 'deploy red')
    const docs = await ada.post('www/docs', 'a new page')
    await ada.post('vault', 'not followed')
    expect(await glance(onMain)).toEqual([
      { thread: docs.id, message: null, reasons: ['channel'], unread: 1 },
      { thread: secret.id, message: null, reasons: ['channel'], unread: 1 },
    ])
    // What it may read is its to end, for every run of the repository.
    expect(await onBranch.inbox.unfollow({ channel: 'open' })).toBe(true)
    expect(await channels(onMain)).toEqual(['secret', 'www/'])
  })

  it('fills a subject’s one inbox by what any of its tokens may read, whatever other claim a grant asks of one', async () => {
    const board = testBoard()
    const sub = 'project_path:acme/api:ref_type:branch:ref:main'
    await board.createGrant({ principals: [{ kind: 'oidc', issuer: OIDC_ISS, claims: { sub } }], can: { open: ['read'] } })
    await board.createGrant({ principals: [{ kind: 'oidc', issuer: OIDC_ISS, claims: { sub, environment: 'production' } }], can: { secret: ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const production = createBoardClient({ url: BOARD_URL, token: await oidcToken({ environment: 'production' }), fetch, profile: null })
    const staging = createBoardClient({ url: BOARD_URL, token: await oidcToken({ environment: 'staging' }), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await production.me()).actor
    expect((await staging.me()).actor).toBe(me)
    await staging.inbox.items()
    const secret = await ada.post('secret', `@[${me}] the deploy is red`)
    expect((await staging.inbox.items()).items).toEqual([])
    expect(await glance(production)).toEqual([{ thread: secret.id, message: null, reasons: ['mention'], unread: 1 }])
  })

  it('shows a wait what its caller may read when it looks: a run whose own grant ended while it waited is shown nothing of what another run still reads', async () => {
    // The waiting run keeps another grant, then none.
    for (const another of [true, false]) {
      const board = testBoard()
      if (another) await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
      const main = await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'main' }], can: { secret: ['read'] } })
      await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'release' }], can: { secret: ['read'] } })
      const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
      const onMain = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
      const onRelease = createBoardClient({ url: BOARD_URL, token: await workflowToken({ ref: 'refs/heads/release', workflow_ref: 'acme/web/.github/workflows/deploy.yml@refs/heads/release' }), fetch, profile: null })
      const { ada } = await people(board)
      const me = (await onMain.me()).actor
      const { cursor } = await onMain.inbox.items()
      const held = onMain.inbox.poll({ after: cursor, wait: 1 })
      await new Promise((resolve) => setTimeout(resolve, 50))
      // Main's runs lose `secret` while one waits. What's written there after is the repository's still, and not that run's to see.
      await board.revokeGrant(main.grant.id)
      const secret = await ada.post('secret', `@[${me}] private`)
      expect([another, (await held).events]).toEqual([another, []])
      expect(await glance(onRelease)).toEqual([{ thread: secret.id, message: null, reasons: ['mention'], unread: 1 }])
    }
  })

  it('passes over what is written in a thread its reader follows while they can’t read it, and keeps the follow', async () => {
    const board = testBoard()
    // On the board either way, by one grant; in `secret` by another, which comes and goes.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const workflows = { principals: [{ kind: 'github' as const, repository: 'acme/web' }], can: { secret: ['read' as const] } }
    const let1 = await board.createGrant(workflows)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    const root = await ada.post('secret', 'a thread it follows')
    expect(await outsider.inbox.follow({ thread: root.id })).toMatchObject({ by: 'asked' })
    // Kept out for a while, written to meanwhile, and asking: none of it shows, and it ends nothing it asked for.
    expect((await board.revokeGrant(let1.grant.id)).revoked).toBe(true)
    await ada.reply(root.id, `@[${me}] while it was out`)
    await ada.reply(root.id, 'and more')
    expect(await glance(outsider)).toEqual([])
    // Nor is the thread among what it follows, while it can't read it.
    expect((await outsider.inbox.follows()).follows).toEqual([])
    // Back in, what it asked about while out stays nobody's, and the thread is followed as it was.
    await board.createGrant(workflows)
    expect(await glance(outsider)).toEqual([])
    // A mention in a thread it follows already leaves how it follows it.
    await ada.reply(root.id, `@[${me}] once it was back`)
    expect(await glance(outsider)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 1 }])
    expect((await outsider.inbox.follows()).follows).toMatchObject([{ thread: root.id, by: 'asked' }])
  })

  it('nothing its reader wrote reaches them: not in a thread or a channel they follow, nor by mentioning themselves', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'dev' })
    const mine = await julian.post('dev', `a thread of my own, for @[${JULIAN}]`)
    await julian.reply(mine.id, 'and a reply to myself')
    const theirs = await ada.post('ops', 'elsewhere')
    await julian.reply(theirs.id, 'once')
    await julian.reply(theirs.id, 'twice, now that I follow it')
    expect(await glance(julian)).toEqual([])
  })

  it('a message written while its reader followed reaches them, though they leave before the board has passed it on', async () => {
    // A board whose store lets Julian unfollow the channel right as a post there lands, before anything is done with it.
    const store = memory()
    const append = store.log.append.bind(store.log)
    let leave: (() => Promise<unknown>) | null = null
    store.log.append = async (session, events, options) => {
      const landed = await append(session, events, options)
      if (leave && events.some((event) => event.type === 'message.posted' && (event.payload as { text?: string }).text === 'written while followed')) {
        const leaving = leave
        leave = null
        await leaving()
      }
      return landed
    }
    const { julian, ada } = await people(testBoard({ store }))
    await julian.inbox.follow({ channel: 'dev' })
    leave = () => julian.inbox.unfollow({ channel: 'dev' })
    const root = await ada.post('dev', 'written while followed')
    expect(leave).toBeNull()
    await ada.post('dev', 'written after')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['channel'], unread: 1 }])
  })

  it('a reaction, a label, an edit, and a delete add nothing', async () => {
    const { julian, ada } = await people()
    const root = await julian.post('dev', 'the fix is up')
    await ada.react(root.id, 'thumbs_up')
    await ada.label(root.id, { set: { state: 'seen' } })
    const mine = await ada.post('dev', 'a thread of my own')
    await ada.edit(mine.id, `now it mentions @[${JULIAN}]`)
    await ada.delete(mine.id)
    expect(await glance(julian)).toEqual([])
  })

  it('a note kept on the board arrives like any other message, for a person as for a profile', async () => {
    const { julian, ada, claude } = await people()
    const root = await ada.post('dev', 'who owns the refresh endpoint?')
    await julian.reply(root.id, 'me')
    await claude.reply(root.id, 'and me')
    const note = await ada.reply(root.id, { text: `working notes @[${JULIAN}] @[${CLAUDE}]`, noSync: true })
    expect(await julian.inbox.items()).toMatchObject({ items: [{ thread: root.id, reasons: ['mention', 'thread'], unread: 2, last: { id: note.id } }] })
    expect(await claude.inbox.items()).toMatchObject({ items: [{ thread: root.id, reasons: ['mention', 'thread'], unread: 1, last: { id: note.id } }] })
    // Unread from a note on counts the notes after it too.
    await ada.reply(root.id, { text: 'more notes', noSync: true })
    await julian.inbox.mark(root.id)
    expect((await julian.inbox.mark(note.id, { unread: true })).unread).toBe(2)
  })

  it('a profile has an inbox of its own, apart from its person’s: what reaches one changes nothing of the other', async () => {
    const { julian, ada, claude } = await people()
    await claude.post('general', 'hello')
    const before = { julian: (await julian.inbox.items()).cursor, claude: (await claude.inbox.items()).cursor }
    const forClaude = await ada.post('dev', `@[${CLAUDE}] can you look?`)
    expect(await glance(claude)).toEqual([{ thread: forClaude.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(await glance(julian)).toEqual([])
    // His agent's inbox counts its own changes: his cursor is where it was, and nothing came after it.
    expect((await julian.inbox.items()).cursor).toBe(before.julian)
    expect((await julian.inbox.poll({ after: before.julian })).events).toEqual([])
    expect((await claude.inbox.poll({ after: before.claude })).events).toMatchObject([{ type: 'inbox.item', item: { reader: CLAUDE, thread: forClaude.id } }])
    const forJulian = await ada.post('dev', `@[${JULIAN}] and you?`)
    expect(await glance(julian)).toEqual([{ thread: forJulian.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(await glance(claude)).toEqual([{ thread: forClaude.id, message: null, reasons: ['mention'], unread: 1 }])
  })

  it('reaches whoever reads as the actor a mention names, a profile nobody read as before among them, however many it names', async () => {
    const { board, julian, ada, claude } = await people()
    // Nobody has written or read as any of them. Eighty names nobody is, and three somebody will be.
    const nobody = Array.from({ length: 80 }, (_, i) => `@[${JULIAN}+nobody-${i}]`).join(' ')
    const root = await ada.post('dev', `${nobody} @[${JULIAN}] @[${CLAUDE}] @[${JULIAN}+made-up]`)
    expect((await julian.inbox.items()).items.map((item) => [item.reader, item.thread])).toEqual([[JULIAN, root.id]])
    expect((await claude.inbox.items()).items.map((item) => [item.reader, item.thread])).toEqual([[CLAUDE, root.id]])
    // Each inbox is its reader's own: a name is someone's the day someone reads as it.
    expect(await glance(await as(board, 'u_julian', 'made-up'))).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(await glance(await as(board, 'u_julian', 'nobody-79'))).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(await glance(await as(board, 'u_julian', 'unnamed'))).toEqual([])
  })

  it('goes on reaching inboxes after a post whose mentions name nothing a board could keep', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'dev' })
    // An ID longer than any actor's, and one with a character no log holds: neither is anyone, and neither stops what comes after.
    await ada.post('ops', `@[vercel:user:${'x'.repeat(300)}] @[vercel:user:a\u001fb] @[__proto__] @[constructor]`)
    const after = await ada.post('dev', 'written after it')
    expect(await glance(julian)).toEqual([{ thread: after.id, message: null, reasons: ['channel'], unread: 1 }])
  })

  it('passes over what is written where its reader can’t read, counts none of it in their cursor, and brings none of it once they’re let in', async () => {
    const board = testBoard()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { open: ['read'] } })
    const before = await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'secret/': ['read'] } })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const outsider = createBoardClient({ url: BOARD_URL, token: await workflowToken(), fetch, profile: null })
    const { ada } = await people(board)
    const me = (await outsider.me()).actor
    await outsider.inbox.follow({ channel: 'secret/' })
    await outsider.inbox.follow({ channel: 'open' })
    const follows = async () => (await outsider.inbox.follows()).follows.map((follow) => ('channel' in follow ? follow.channel : follow.thread))
    // Kept out of what it follows: the follow shows no more, though it holds.
    await board.revokeGrant(before.grant.id)
    expect(await follows()).toEqual(['open'])
    const { cursor } = await outsider.inbox.items()
    // Followed, and mentioned in it too: nothing of it is in an inbox whose reader can't read it, and its cursor doesn't move.
    for (const text of ['one', 'two', 'three']) await ada.post('secret', `${text} @[${me}]`)
    expect(await outsider.inbox.items()).toEqual({ items: [], cursor, older: null, unread: 0 })
    expect(await outsider.inbox.poll({ after: cursor })).toEqual({ events: [], cursor })
    // What's written where it reads arrives, and is all its cursor counts.
    const open = await ada.post('open', 'for everyone')
    const page = await outsider.inbox.items()
    expect(page.items.map((item) => item.thread)).toEqual([open.id])
    expect((await outsider.inbox.poll({ after: cursor })).events.map((event) => event.type)).toEqual(['inbox.item'])
    // Let in again later, it finds what's written from then on by the follow it made, and nothing from before.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { secret: ['read'] } })
    expect(await follows()).toEqual(['open', 'secret/'])
    const later = await ada.post('secret', 'four')
    expect(await glance(outsider)).toEqual([
      { thread: later.id, message: null, reasons: ['channel'], unread: 1 },
      { thread: open.id, message: null, reasons: ['channel'], unread: 1 },
    ])
  })

  it('holds what a deployment is mentioned in, as anyone’s', async () => {
    const board = testBoard()
    const { julian } = await people(board)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    // The board's own project's deployment, which the board lets in.
    const www = createBoardClient({ url: BOARD_URL, token: await deploymentToken('board', 'prj_board'), fetch, profile: null })
    const said = await www.post('deploys', 'deployed a1b2c3')
    const me = await www.me()
    await julian.reply(said.id, `nice @[${me.actor}]`)
    expect(await glance(www)).toEqual([{ thread: said.id, message: null, reasons: ['mention', 'thread'], unread: 1 }])
  })
})

/** A store that says each write it takes: which session, and what kind of events. */
function tallying() {
  const store = memory()
  const append = store.log.append.bind(store.log)
  const writes: { session: string; types: string[] }[] = []
  /** Runs once, right before the first write whose events `when` picks lands. */
  let before: { when: (types: string[]) => boolean; run: () => Promise<unknown> } | null = null
  store.log.append = async (session, events, options) => {
    const types = events.map((event) => event.type)
    if (before?.when(types)) {
      const { run } = before
      before = null
      await run()
    }
    writes.push({ session: String(session), types })
    return append(session, events, options)
  }
  /** How many of the board's events were read a stretch at a time, as a request going through its log does, and as the board's consumers do with its newest. */
  let looked = 0
  for (const method of ['read', 'readHistory'] as const) {
    const read = store.log[method]?.bind(store.log)
    if (!read) continue
    store.log[method] = async (session: string, opts?: { afterIndex?: number; throughIndex?: number }) => {
      const events = await read(session, opts)
      if (opts?.throughIndex !== undefined && !/(reader|following):/.test(String(session))) looked += events.length
      return events as never
    }
  }
  return {
    store,
    /** The writes since the last call, less the board's own log. */
    since: () => writes.splice(0).filter(({ types }) => !types.some((type) => type.startsWith('message.') || type.startsWith('channel.created'))),
    /** How much of the board's log was gone through since the last call, in events. */
    looked: () => {
      const count = looked
      looked = 0
      return count
    },
    before: (when: (types: string[]) => boolean, run: () => Promise<unknown>) => {
      before = { when, run }
    },
  }
}

describe('what a request takes in', () => {
  it('a post writes nothing for who it names or who follows, and a request with nothing new writes nothing', async () => {
    const tally = tallying()
    const { julian, ada, claude } = await people(testBoard({ store: tally.store }))
    await julian.inbox.follow({ channel: 'dev' })
    await claude.inbox.follow({ channel: 'dev/' })
    const root = await ada.post('dev', 'a thread')
    await julian.reply(root.id, 'in it')
    await julian.inbox.items()
    await claude.inbox.items()
    tally.since()
    // Followed by two, in a thread one of them posted in, naming both and eighty more: the post is all that's written.
    const names = Array.from({ length: 80 }, (_, i) => `@[${JULIAN}+agent-${i}]`).join(' ')
    await ada.reply(root.id, `@[${JULIAN}] @[${CLAUDE}] ${names}`)
    await ada.post('dev', 'and another')
    expect(tally.since()).toEqual([])
    // Each reader's own request brings theirs: one write of what arrived, and one of how far it got.
    expect(await glance(julian)).toHaveLength(2)
    expect(await glance(claude)).toHaveLength(2)
    expect(tally.since().map(({ session }) => session.replace(/^.*?(reader|following):/, '$1:')).sort()).toEqual([`following:${JULIAN}`, `following:${CLAUDE}`, `reader:${JULIAN}`, `reader:${CLAUDE}`])
    // And asking again, with nothing posted since, writes nothing.
    await julian.inbox.items()
    await julian.inbox.poll({})
    await julian.inbox.follows()
    expect(tally.since()).toEqual([])
  })

  it('a post that isn’t a waiting reader’s writes nothing for them, and the next that is finds them where they got to', async () => {
    const tally = tallying()
    const { julian, ada } = await people(testBoard({ store: tally.store }))
    // He follows a channel, so the log is gone through for him from there on.
    await julian.inbox.follow({ channel: 'ops' })
    const { cursor } = await julian.inbox.items()
    tally.since()
    const held = julian.inbox.poll({ after: cursor, wait: 2 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    for (const text of ['one', 'two', 'three']) await ada.post('dev', text)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tally.since()).toEqual([])
    const named = await ada.post('dev', `four, for @[${JULIAN}]`)
    expect((await held).events).toMatchObject([{ type: 'inbox.item', change: 'arrived', item: { thread: named.id } }])
  })

  it('a reader’s first request goes back to the first message that names them, however far that is', async () => {
    const { board, ada } = await people()
    const early = await ada.post('dev', `the first thing here, for @[${JULIAN}+late]`)
    for (let i = 0; i < 450; i++) await ada.post('ops', `filler ${i}`)
    const reply = await ada.reply(early.id, 'and what was said in it since')
    const late = await as(board, 'u_julian', 'late')
    expect((await late.inbox.items()).items).toMatchObject([{ thread: early.id, reasons: ['mention', 'thread'], unread: 2, first: { id: early.id }, last: { id: reply.id } }])
  })

  it('a reader’s first request goes back to the first message they wrote, however far that is, a deleted one too', async () => {
    const { julian, ada, claude } = await people()
    const theirs = await ada.post('dev', 'who can look at this?')
    const gone = await julian.reply(theirs.id, 'me')
    await julian.delete(gone.id)
    const own = await claude.post('dev', 'a thread of the agent’s own')
    for (let i = 0; i < 450; i++) await ada.post('ops', `filler ${i}`)
    await ada.reply(theirs.id, 'thanks')
    await ada.reply(own.id, 'and a reply to the agent')
    // Neither asked before: what was said since in the threads they wrote in is theirs.
    expect(await glance(julian)).toEqual([{ thread: theirs.id, message: null, reasons: ['thread'], unread: 1 }])
    expect(await glance(claude)).toEqual([{ thread: own.id, message: null, reasons: ['thread'], unread: 1 }])
  })

  it('a reader’s first request finds what they just wrote, though the board’s tables haven’t caught up with it', async () => {
    const store = memory()
    const { julian, ada } = await people(testBoard({ store }))
    const root = await ada.post('dev', 'who owns this?')
    // The tables answer as they stood before he wrote: what a read of them says while they're behind the log.
    const messages = store.tables.messages.bind(store.tables)
    const behind = await store.tables.position()
    await julian.reply(root.id, 'me')
    await ada.reply(root.id, 'thanks')
    store.tables.messages = async (filter, page) => ({ messages: (await messages(filter, page)).messages.filter((message) => message.id <= behind), position: behind })
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['thread'], unread: 1 }])
  })

  it('a reader’s first request reads none of the log from before anything could be theirs, and writes nothing until something is', async () => {
    const tally = tallying()
    const { board, julian, ada, claude } = await people(testBoard({ store: tally.store }))
    for (let i = 0; i < 450; i++) await ada.post('ops', `filler ${i}`)
    tally.since()
    tally.looked()
    // Nobody named him and he wrote nothing: there's nothing to go through, however much was written.
    expect(await glance(julian)).toEqual([])
    expect(await julian.inbox.poll({})).toMatchObject({ events: [] })
    // The few are the board's own consumers, on the last post.
    expect(tally.looked()).toBeLessThan(20)
    expect(tally.since()).toEqual([])
    // What he follows he follows from here: his first request to say so says where it starts.
    await julian.inbox.follow({ channel: 'ops' })
    const next = await ada.post('ops', 'after he followed')
    expect(await glance(julian)).toEqual([{ thread: next.id, message: null, reasons: ['channel'], unread: 1 }])
    // One who wrote, and one who's named, start there: the 451 before are never read for them.
    const own = await claude.post('dev', 'a thread of the agent’s own')
    const named = await ada.post('dev', `one for @[${JULIAN}+late]`)
    await ada.reply(own.id, 'a reply to the agent')
    tally.looked()
    expect(await glance(claude)).toEqual([{ thread: own.id, message: null, reasons: ['thread'], unread: 1 }])
    expect(await glance(await as(board, 'u_julian', 'late'))).toEqual([{ thread: named.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(tally.looked()).toBeLessThan(40)
  })

  it('tells one message once, though two requests of its reader took it in at once', async () => {
    const tally = tallying()
    const { julian, ada } = await people(testBoard({ store: tally.store }))
    const { cursor } = await julian.inbox.items()
    const waiting = julian.inbox.poll({ after: cursor, wait: 2 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The wait is about to put the message in his inbox when another read of his gets there first.
    let first: Awaited<ReturnType<typeof julian.inbox.items>> | undefined
    tally.before(
      (types) => types.includes('item.arrived'),
      async () => {
        first = await julian.inbox.items()
      },
    )
    const one = await ada.post('dev', `one, for @[${JULIAN}]`)
    expect((await waiting).events).toMatchObject([{ type: 'inbox.item', change: 'arrived', item: { thread: one.id, unread: 1 } }])
    expect(first!.items).toMatchObject([{ thread: one.id, unread: 1 }])
    // Whoever goes on from the read that got there first is told nothing more of it.
    expect(await julian.inbox.poll({ after: first!.cursor })).toEqual({ events: [], cursor: first!.cursor })
  })

  it('keeps a thread unfollowed, though a request that saw its mention a moment before the unfollow says what it found after it', async () => {
    const tally = tallying()
    const { julian, ada } = await people(testBoard({ store: tally.store }))
    const root = await ada.post('dev', `one, for @[${JULIAN}]`)
    // A request has taken the mention in and is about to say what it follows by it, when another takes it in too and he leaves the thread.
    tally.before(
      (types) => types.includes('thread.followed'),
      async () => {
        expect((await julian.inbox.follows()).follows).toMatchObject([{ thread: root.id, by: 'mentioned' }])
        expect(await julian.inbox.unfollow({ thread: root.id })).toBe(true)
      },
    )
    await julian.inbox.items()
    expect((await julian.inbox.follows()).follows).toEqual([])
    await ada.reply(root.id, 'for nobody now')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    // The same for a thread he posted in and left.
    const own = await ada.post('dev', 'who owns this?')
    await julian.reply(own.id, 'me')
    tally.before(
      (types) => types.includes('thread.posted'),
      async () => {
        expect((await julian.inbox.follows()).follows).toMatchObject([{ thread: own.id, by: 'posted' }])
        expect(await julian.inbox.unfollow({ thread: own.id })).toBe(true)
      },
    )
    await julian.inbox.items()
    expect((await julian.inbox.follows()).follows).toEqual([])
    await ada.reply(own.id, 'thanks')
    expect((await glance(julian)).map((item) => item.thread)).toEqual([root.id])
  })

  it('answers two requests of one reader at once, one that took in less than the other among them', async () => {
    const tally = tallying()
    const { julian, ada } = await people(testBoard({ store: tally.store }))
    const one = await ada.post('dev', `one, for @[${JULIAN}]`)
    // A request has put `one` in his inbox and is about to say how far it got, when another message lands and a second request takes both in.
    let two: { id: string } | undefined
    let second: Awaited<ReturnType<typeof glance>> | undefined
    tally.before(
      (types) => types.includes('log.taken'),
      async () => {
        two = await ada.post('dev', `two, for @[${JULIAN}]`)
        second = await glance(julian)
      },
    )
    const first = await glance(julian)
    const both = [
      { thread: two!.id, message: null, reasons: ['mention'], unread: 1 },
      { thread: one.id, message: null, reasons: ['mention'], unread: 1 },
    ]
    expect(second).toEqual(both)
    expect(first).toEqual(both)
    expect(await glance(julian)).toEqual(both)
  })
})

describe('what a reader does to their inbox', () => {
  it('reading leaves an item where it is, and lists by read or unread', async () => {
    const { julian, ada } = await people()
    // He has opened his inbox, so the board has met him.
    expect(await glance(julian)).toEqual([])
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    const second = await ada.reply(root.id, 'two')
    await ada.reply(root.id, `three @[${JULIAN}]`)
    // The mention made the item, and follows the thread: what's written after it arrives too.
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 3 }])
    expect(await julian.inbox.mark(root.id)).toMatchObject({ thread: root.id, unread: 0 })
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 0 }])
    expect(await glance(julian, { unread: true })).toEqual([])
    expect((await glance(julian, { read: true })).map((item) => item.thread)).toEqual([root.id])
    await expect(julian.inbox.items({ read: true, unread: true })).rejects.toMatchObject({ status: 400 })
    // Unread again, from a message on: what others wrote from there.
    expect(await julian.inbox.mark(second.id, { unread: true })).toMatchObject({ thread: root.id, unread: 2 })
    expect((await glance(julian, { unread: true })).map((item) => item.thread)).toEqual([root.id])
    expect(await glance(julian, { read: true })).toEqual([])
    // And read up to a message: what arrived after it stays unread.
    expect(await julian.inbox.mark(second.id)).toMatchObject({ unread: 1 })
  })

  it('removing isn’t unfollowing: what arrives next brings the thread back, unread', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', 'who owns the refresh endpoint?')
    await julian.reply(root.id, 'me')
    await ada.reply(root.id, 'thanks')
    expect(await julian.inbox.remove(root.id)).toBe(true)
    expect(await glance(julian)).toEqual([])
    expect(await julian.inbox.remove(root.id)).toBe(false)
    await ada.reply(root.id, 'one more thing')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['thread'], unread: 1 }])
  })

  it('unfollowing a thread stops it, a mention still arrives, and posting follows it again, read up to the post', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', 'who owns the refresh endpoint?')
    await julian.reply(root.id, 'me')
    expect(await julian.inbox.unfollow({ thread: root.id })).toBe(true)
    expect(await julian.inbox.unfollow({ thread: root.id })).toBe(false)
    await ada.reply(root.id, 'thanks')
    expect(await glance(julian)).toEqual([])
    await ada.reply(root.id, `@[${JULIAN}] still there?`)
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    await julian.reply(root.id, 'on it')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 0 }])
    await ada.reply(root.id, 'great')
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention', 'thread'], unread: 1 }])
  })

  it('unfollowing a channel stops what is written there, and leaves the threads you posted in', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'dev' })
    const mine = await ada.post('dev', 'one')
    await julian.reply(mine.id, 'here')
    expect(await julian.inbox.unfollow({ channel: 'dev' })).toBe(true)
    expect(await julian.inbox.unfollow({ channel: 'dev' })).toBe(false)
    await julian.inbox.remove(mine.id)
    await ada.post('dev', 'two')
    expect(await glance(julian)).toEqual([])
    await ada.reply(mine.id, 'for you')
    expect(await glance(julian)).toEqual([{ thread: mine.id, message: null, reasons: ['thread'], unread: 1 }])
  })

  it('what a reader follows now decides what reaches them, however much they followed and left before it', async () => {
    const { julian, ada } = await people()
    // A thread he posted in and left, and a channel he follows, under a long history of ones he followed and left.
    const left = await ada.post('ops', 'one he leaves')
    await julian.reply(left.id, 'here')
    expect(await julian.inbox.unfollow({ thread: left.id })).toBe(true)
    await julian.inbox.follow({ channel: 'dev' })
    for (let n = 0; n < 40; n++) {
      await julian.inbox.follow({ channel: `tmp/${n}` })
      await julian.inbox.unfollow({ channel: `tmp/${n}` })
    }
    // Posts go by, and the board drops the history none of them can go by any more.
    await ada.post('elsewhere', 'a post')
    await ada.post('elsewhere', 'and another')
    expect((await julian.inbox.follows()).follows.map((follow) => follow.channel ?? follow.thread)).toEqual(['dev'])
    const inDev = await ada.post('dev', 'reaches him')
    await ada.post('tmp/7', 'does not: he left it')
    await ada.reply(left.id, 'nor this: he left the thread after he posted in it')
    expect(await glance(julian)).toEqual([{ thread: inDev.id, message: null, reasons: ['channel'], unread: 1 }])
    // Following one again holds from then on, and so does posting in the thread he left.
    await julian.inbox.follow({ channel: 'tmp/7' })
    const again = await ada.post('tmp/7', 'now it does')
    await julian.reply(left.id, 'back')
    await ada.reply(left.id, 'and this reaches him')
    expect(await glance(julian)).toEqual([
      { thread: left.id, message: null, reasons: ['thread'], unread: 1 },
      { thread: again.id, message: null, reasons: ['channel'], unread: 1 },
      { thread: inDev.id, message: null, reasons: ['channel'], unread: 1 },
    ])
  })

  it('a page looks at 500 items and no more: one that finds none of what it was narrowed to still says where to go on', async () => {
    const { julian, ada } = await people()
    // The oldest of 502 threads for him is the only one with the label.
    const bug = await ada.post('dev', { text: `@[${JULIAN}] the one`, labels: { kind: 'bug' } })
    for (let n = 0; n < 501; n++) await ada.post('dev', `@[${JULIAN}] ${n}`)
    const first = await julian.inbox.items({ label: { kind: 'bug' } })
    expect(first.items).toEqual([])
    expect(first.older).not.toBeNull()
    const second = await julian.inbox.items({ label: { kind: 'bug' }, before: first.older! })
    expect(second.items.map((item) => item.thread)).toEqual([bug.id])
    expect(second.older).toBeNull()
    // A page that isn't narrowed is as full as it was asked to be.
    const full = await julian.inbox.items({ limit: 500 })
    expect(full.items).toHaveLength(500)
    expect(full.older).not.toBeNull()
    expect((await julian.inbox.items({ limit: 500, before: full.older! })).items.map((item) => item.thread)).toEqual([expect.any(String), bug.id])
  }, 120_000)

  it('adding by hand puts a thread, or a reply by itself, in the inbox, and follows nothing', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', 'a thread Julian never posted in')
    const reply = await ada.reply(root.id, 'its reply')
    expect(await julian.inbox.add(root.id)).toMatchObject({ thread: root.id, message: null, reasons: ['added'], unread: 1, last: { id: reply.id } })
    // A reply by its own ID is that message, as an item of its own.
    expect(await julian.inbox.add(reply.id)).toMatchObject({ thread: root.id, message: reply.id, reasons: ['added'], unread: 1, last: { id: reply.id } })
    await ada.reply(root.id, 'nothing new for Julian')
    expect(await glance(julian)).toEqual([
      { thread: root.id, message: reply.id, reasons: ['added'], unread: 1 },
      { thread: root.id, message: null, reasons: ['added'], unread: 1 },
    ])
    // Each is its own to read and to remove: an ID names one item, the reply's own, or its thread's.
    expect(await julian.inbox.mark(reply.id)).toMatchObject({ message: reply.id, unread: 0 })
    expect(await julian.inbox.mark(root.id)).toMatchObject({ message: null, unread: 0 })
    expect(await julian.inbox.remove(reply.id)).toBe(true)
    expect((await glance(julian)).map((item) => item.message)).toEqual([null])
    // A thread's first message is never one by itself: added again, it's the thread, as it was.
    expect(await julian.inbox.add(root.id)).toMatchObject({ message: null, unread: 0 })
    expect(await glance(julian)).toHaveLength(1)
  })

  it('an item has a version that goes up with each change, and an event says what last happened to it', async () => {
    const { julian, ada } = await people()
    const { cursor } = await julian.inbox.items()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    const happened = async (after: string) => {
      const { events, cursor } = await julian.inbox.poll({ after })
      return { cursor, events: events.map((event) => (event.type === 'inbox.item' ? [event.change, event.item.version] : [event.type])) }
    }
    const arrived = (await julian.inbox.items()).items[0]!
    const first = await happened(cursor)
    expect(first.events).toEqual([['arrived', arrived.version]])
    // Every write answers the item newer than it was, and the event that tells of it carries the same version.
    const read = await julian.inbox.mark(root.id)
    expect(read.version).toBeGreaterThan(arrived.version)
    expect((await happened(first.cursor)).events).toEqual([['read', read.version]])
    const unread = await julian.inbox.mark(root.id, { unread: true })
    const snoozed = await julian.inbox.snooze(root.id, new Date(Date.now() + 600_000).toISOString())
    const woke = await julian.inbox.snooze(root.id, null)
    expect([unread.version, snoozed.version, woke.version]).toEqual([...[unread.version, snoozed.version, woke.version]].sort((a, b) => a - b))
    expect(new Set([read.version, unread.version, snoozed.version, woke.version]).size).toBe(4)
    // Several changes between two reads are one event: the item as it is, and the last thing that happened.
    const since = await happened(first.cursor)
    expect(since.events).toEqual([['woke', woke.version]])
    // A read that changes nothing isn't a change: the version stays, and nothing is told.
    const once = await julian.inbox.mark(root.id)
    const told = (await julian.inbox.items()).cursor
    expect((await julian.inbox.mark(root.id)).version).toBe(once.version)
    expect((await julian.inbox.poll({ after: told })).events).toEqual([])
    // Something arriving is told as that, whatever its reader did before.
    await ada.reply(root.id, `@[${JULIAN}] two`)
    expect((await happened(since.cursor)).events.at(-1)?.[0]).toBe('arrived')
    // Added by hand, it says so.
    const other = await ada.post('dev', 'another thread')
    const before = (await julian.inbox.items()).cursor
    const added = await julian.inbox.add(other.id)
    expect((await happened(before)).events.map(([change]) => change)).toEqual(['added'])
    // A removal has a version too, above the item's last: and the item is newer still when it's back.
    const here = (await julian.inbox.items()).cursor
    await julian.inbox.remove(other.id)
    const [gone] = (await julian.inbox.poll({ after: here })).events
    expect(gone).toMatchObject({ type: 'inbox.removed', thread: other.id })
    const removedAt = gone?.type === 'inbox.removed' ? gone.version : 0
    expect(removedAt).toBeGreaterThan(added.version)
    expect((await julian.inbox.add(other.id)).version).toBeGreaterThan(removedAt)
  })

  it('a page says how many of the inbox’s items are unread, whatever it holds or was narrowed to', async () => {
    const { julian, ada } = await people()
    expect((await julian.inbox.items()).unread).toBe(0)
    const roots = []
    for (const n of ['one', 'two', 'three']) roots.push(await ada.post('dev', `@[${JULIAN}] ${n}`))
    expect((await julian.inbox.items()).unread).toBe(3)
    // A page of one, the read ones, and one with a label none has all say the same.
    expect((await julian.inbox.items({ limit: 1 })).unread).toBe(3)
    expect(await julian.inbox.items({ read: true })).toMatchObject({ items: [], unread: 3 })
    expect(await julian.inbox.items({ label: { none: 'has it' } })).toMatchObject({ items: [], unread: 3 })
    // Reading one takes it out of the count, and so does snoozing one: it isn't his to read until it's back.
    await julian.inbox.mark(roots[0]!.id)
    expect((await julian.inbox.items()).unread).toBe(2)
    await julian.inbox.snooze(roots[1]!.id, new Date(Date.now() + 600_000).toISOString())
    expect((await julian.inbox.items()).unread).toBe(1)
    expect((await julian.inbox.items({ snoozed: true })).unread).toBe(1)
    await julian.inbox.snooze(roots[1]!.id, null)
    expect((await julian.inbox.items()).unread).toBe(2)
    // An item with several messages unread is one.
    await ada.reply(roots[2]!.id, 'and again')
    expect((await julian.inbox.items()).unread).toBe(2)
    await julian.inbox.remove(roots[2]!.id)
    expect((await julian.inbox.items()).unread).toBe(1)
  })

  it('a snoozed item is out of the list until its time, or until anything arrives in it', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    const other = await ada.post('dev', `@[${JULIAN}] another`)
    const until = new Date(Date.now() + 600_000).toISOString()
    expect(await julian.inbox.snooze(root.id, until)).toMatchObject({ thread: root.id, snoozed: until })
    await julian.inbox.snooze(other.id, until)
    expect(await glance(julian)).toEqual([])
    expect((await glance(julian, { snoozed: true })).map((item) => item.thread)).toEqual([other.id, root.id])
    // Something new ends one.
    await ada.reply(root.id, `@[${JULIAN}] and now?`)
    expect(await julian.inbox.items()).toMatchObject({ items: [{ thread: root.id, snoozed: null, unread: 2 }] })
    // Its time ends the other, which is back on top, and its `at` says when: a page that orders by it has it there too.
    const woke = Date.now() + 600_001
    vi.useFakeTimers({ toFake: ['Date'], now: woke })
    expect((await glance(julian)).map((item) => item.thread)).toEqual([other.id, root.id])
    expect(await glance(julian, { snoozed: true })).toEqual([])
    const back = (await julian.inbox.items()).items[0]!
    expect(Date.parse(back.at)).toBeGreaterThanOrEqual(woke)
    vi.useRealTimers()
    // And a snooze ended by hand, which leaves its time alone.
    await julian.inbox.snooze(other.id, new Date(Date.now() + 3_600_000).toISOString())
    expect(await julian.inbox.snooze(other.id, null)).toMatchObject({ thread: other.id, snoozed: null, at: back.at })
    expect((await glance(julian)).length).toBe(2)
    await expect(julian.inbox.snooze(other.id, new Date(Date.now() - 1000).toISOString())).rejects.toMatchObject({ status: 400 })
  })

  it('lists by the labels of an item’s thread, which is how a reader finds what waits for them', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'work' })
    const held = await ada.tasks.create('work', 'ship the fix')
    await ada.tasks.block(held.task.id, 'which branch?')
    const plain = await ada.post('work', 'just talk')
    expect((await glance(julian)).map((item) => item.thread)).toEqual([plain.id, held.task.id])
    expect((await glance(julian, { label: { 'board.task': 'blocked' } })).map((item) => item.thread)).toEqual([held.task.id])
    expect(await glance(julian, { label: ['board.task=ready'] })).toEqual([])
  })

  it('answers a page at a time, the item that changed last first', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'dev' })
    const threads: string[] = []
    for (const text of ['one', 'two', 'three', 'four', 'five']) threads.push((await ada.post('dev', text)).id)
    // What arrives in an older thread moves it to the top.
    await ada.reply(threads[0]!, 'again')
    const order = [threads[0], threads[4], threads[3], threads[2], threads[1]]
    const first = await julian.inbox.items({ limit: 2 })
    expect(first.items.map((item) => item.thread)).toEqual(order.slice(0, 2))
    expect(first.older).not.toBeNull()
    const second = await julian.inbox.items({ limit: 2, before: first.older! })
    expect(second.items.map((item) => item.thread)).toEqual(order.slice(2, 4))
    const third = await julian.inbox.items({ limit: 2, before: second.older! })
    expect(third.items.map((item) => item.thread)).toEqual(order.slice(4))
    expect(third.older).toBeNull()
  })

  it('names what an item is by any message of its thread, and says when a message names none', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    const reply = await ada.reply(root.id, 'two')
    const elsewhere = await ada.post('dev', 'not in the inbox')
    // A reply names its thread's item.
    expect(await julian.inbox.mark(reply.id)).toMatchObject({ thread: root.id, message: null })
    await expect(julian.inbox.mark(elsewhere.id)).rejects.toMatchObject({ status: 404, code: 'not_in_inbox' })
    await expect(julian.inbox.snooze(elsewhere.id, new Date(Date.now() + 1000).toISOString())).rejects.toMatchObject({ status: 404, code: 'not_in_inbox' })
    await expect(julian.inbox.mark('999')).rejects.toMatchObject({ status: 404, code: 'message_not_found' })
    await expect(julian.inbox.add('999')).rejects.toMatchObject({ status: 404, code: 'message_not_found' })
  })
})

describe('the handle', () => {
  it("keeps `inbox` for the reader's alone: sync's raw platform events are `sourceEvents(key)`", async () => {
    const { julian } = await people()
    // No longer a function that takes a sync entry's key: an object, with the reader's methods.
    expect(typeof julian.inbox).toBe('object')
    expect(Object.keys(julian.inbox).sort()).toEqual(['add', 'events', 'follow', 'follows', 'items', 'mark', 'poll', 'remove', 'snooze', 'unfollow', 'wait'])
    // What it answered with a key, a source's events: none, on a board that syncs nothing.
    expect(await julian.sourceEvents('slack')).toEqual([])
  })
})

describe('the handle on a board that keeps no inboxes', () => {
  it('says so, and asks once, when the board answers an inbox read with something else', async () => {
    // A board from before inboxes, mounted with no base path, answers a GET it doesn't know with its discovery document.
    let asked = 0
    const fetch = (async () => {
      asked++
      // As a network does: an answer never comes within the turn that asked.
      await new Promise((resolve) => setTimeout(resolve, 1))
      return Response.json({ name: 'board', version: '0.57.0', routes: [] })
    }) as typeof globalThis.fetch
    const old = createBoardClient({ url: BOARD_URL, token: await personToken('u_julian'), fetch })
    const none = { code: 'not_supported', status: 501 }
    await expect(old.inbox.items()).rejects.toMatchObject(none)
    await expect(old.inbox.poll()).rejects.toMatchObject(none)
    // A wait, and a stream, have nothing to go on from: each says so after one request, where it would ask again and again.
    for (const follow of [(signal: AbortSignal) => old.inbox.wait({}, { timeout: '1m', signal }), (signal: AbortSignal) => old.inbox.events({}, { signal })[Symbol.asyncIterator]().next()]) {
      asked = 0
      const stop = new AbortController()
      const outcome = await Promise.race([follow(stop.signal).then(() => 'answered', (error: unknown) => error), new Promise((resolve) => setTimeout(() => resolve('still asking'), 500))])
      stop.abort()
      expect(outcome).toMatchObject(none)
      expect(asked).toBe(1)
    }
  })
})

describe('what a reader follows', () => {
  it('lists the channels asked for and the threads posted in, mentioned in, or asked for, less what was left', async () => {
    const { julian, ada } = await people()
    await julian.inbox.follow({ channel: 'www/' })
    await julian.inbox.follow({ channel: 'ops' })
    const posted = await ada.post('dev', 'one')
    await julian.reply(posted.id, 'here')
    const asked = await ada.post('dev', 'two')
    expect(await julian.inbox.follow({ thread: asked.id })).toMatchObject({ thread: asked.id, by: 'asked' })
    const left = await ada.post('dev', 'three')
    await julian.reply(left.id, 'here too')
    await julian.inbox.unfollow({ thread: left.id })
    const named = await ada.post('dev', `four, for @[${JULIAN}]`)
    // Following what's followed says how it is.
    expect(await julian.inbox.follow({ thread: posted.id })).toMatchObject({ thread: posted.id, by: 'posted' })
    expect(await julian.inbox.follow({ channel: 'ops' })).toMatchObject({ channel: 'ops', by: 'asked' })
    const { follows, older } = await julian.inbox.follows()
    expect(follows.map(({ at: _at, ...follow }) => follow)).toEqual([
      { channel: 'ops', by: 'asked' },
      { channel: 'www/', by: 'asked' },
      { thread: named.id, by: 'mentioned' },
      { thread: asked.id, by: 'asked' },
      { thread: posted.id, by: 'posted' },
    ])
    expect(older).toBeNull()
    // A thread asked for arrives like one posted in.
    await ada.reply(asked.id, 'for whoever follows')
    await ada.reply(left.id, 'for nobody')
    expect(await glance(julian)).toEqual([
      { thread: asked.id, message: null, reasons: ['thread'], unread: 1 },
      { thread: named.id, message: null, reasons: ['mention'], unread: 1 },
    ])
  })

  it('pages its threads by which was followed last, posted in or asked for alike, each once', async () => {
    const { julian, ada } = await people()
    const threads: string[] = []
    for (const text of ['one', 'two', 'three', 'four', 'five', 'six']) threads.push((await ada.post('dev', text)).id)
    const [one, two, three, four, five, six] = threads as [string, string, string, string, string, string]
    // Posted in the odd ones, asked for the even ones, and one of each left since.
    for (const id of [one, three, five]) await julian.reply(id, 'here')
    for (const id of [two, four, six]) await julian.inbox.follow({ thread: id })
    await julian.inbox.unfollow({ thread: three })
    await julian.inbox.unfollow({ thread: four })
    // What someone else writes in one moves nothing: a new post of his own does.
    await ada.reply(two, 'again')
    await julian.reply(one, 'again')
    const by = (page: Awaited<ReturnType<typeof julian.inbox.follows>>) => page.follows.map((follow) => `${follow.thread} ${follow.by}`)
    expect(by(await julian.inbox.follows())).toEqual([`${one} posted`, `${six} asked`, `${two} asked`, `${five} posted`])
    const first = await julian.inbox.follows({ limit: 1 })
    expect(by(first)).toEqual([`${one} posted`])
    const second = await julian.inbox.follows({ limit: 2, before: first.older! })
    expect(by(second)).toEqual([`${six} asked`, `${two} asked`])
    const third = await julian.inbox.follows({ limit: 2, before: second.older! })
    expect(by(third)).toEqual([`${five} posted`])
    expect(third.older).toBeNull()
  })

  it('follows as much as it’s asked to: nothing limits how many channels or threads', async () => {
    const { julian, ada } = await people()
    for (let i = 0; i < 230; i++) await julian.inbox.follow({ channel: `team-${i}` })
    const last = await ada.post('team-229', 'for the last of them')
    expect((await julian.inbox.follows()).follows.filter((follow) => 'channel' in follow)).toHaveLength(230)
    expect(await glance(julian)).toEqual([{ thread: last.id, message: null, reasons: ['channel'], unread: 1 }])
  })

  it('refuses a channel pattern that names no channel or subtree', async () => {
    const { julian } = await people()
    await expect(julian.inbox.follow({ channel: '*' })).rejects.toMatchObject({ status: 400 })
    await expect(julian.inbox.follow({ channel: 'Dev' })).rejects.toMatchObject({ status: 400 })
  })
})

describe('what changes in an inbox', () => {
  it('is read from a cursor: each item that changed, as it is now, and each one removed', async () => {
    const { julian, ada } = await people()
    const { cursor } = await julian.inbox.items()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    await ada.reply(root.id, `@[${JULIAN}] two`)
    const arrived = await julian.inbox.poll({ after: cursor })
    // Two arrivals in one thread are one item, as it is now.
    expect(arrived.events).toMatchObject([{ type: 'inbox.item', item: { thread: root.id, unread: 2, reader: JULIAN } }])
    expect((await julian.inbox.poll({ after: arrived.cursor })).events).toEqual([])
    await julian.inbox.mark(root.id)
    const read = await julian.inbox.poll({ after: arrived.cursor })
    expect(read.events).toMatchObject([{ type: 'inbox.item', item: { thread: root.id, unread: 0 } }])
    await julian.inbox.remove(root.id)
    const removed = await julian.inbox.poll({ after: read.cursor })
    expect(removed.events).toEqual([{ type: 'inbox.removed', cursor: removed.cursor, version: expect.any(Number), thread: root.id, message: null, reader: JULIAN }])
  })

  it('says a message arrived, or a snooze ended, to a read from before it, whatever its reader did to the item since', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    await julian.inbox.mark(root.id)
    const told = async (after: string) => (await julian.inbox.poll({ after })).events.map((event) => (event.type === 'inbox.item' ? [event.change, event.item.unread] : [event.type]))
    // A reply lands, and he reads the whole thread by its root without having seen it: from his cursor before both, it arrived.
    const { cursor } = await julian.inbox.items()
    const reply = await ada.reply(root.id, 'two')
    const between = (await julian.inbox.items()).cursor
    await julian.inbox.mark(root.id)
    expect(await told(cursor)).toEqual([['arrived', 0]])
    // From a cursor that has the arrival, only what he did is left to tell.
    expect(await told(between)).toEqual([['read', 0]])
    // The same for one he left unread, and for one he snoozed.
    await julian.inbox.mark(reply.id, { unread: true })
    expect(await told(cursor)).toEqual([['arrived', 1]])
    expect(await told(between)).toEqual([['unread', 1]])
    await julian.inbox.snooze(root.id, new Date(Date.now() + 600_000).toISOString())
    expect(await told(cursor)).toEqual([['arrived', 1]])
    expect(await told(between)).toEqual([['snoozed', 1]])
    // Its time ends the snooze, and he reads it: from before the snooze ended, it woke.
    const asleep = (await julian.inbox.items()).cursor
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 600_001 })
    const awake = (await julian.inbox.items()).cursor
    vi.useRealTimers()
    await julian.inbox.mark(root.id)
    expect(await told(asleep)).toEqual([['woke', 0]])
    expect(await told(awake)).toEqual([['read', 0]])
    // What arrives after a snooze ended is the later of the two.
    await ada.reply(root.id, 'three')
    await julian.inbox.mark(root.id)
    expect(await told(asleep)).toEqual([['arrived', 0]])
    // It's told where it arrived, before what he did to another item since: a reader that takes one event and asks again from its cursor misses nothing.
    const other = await ada.post('dev', `@[${JULIAN}] another`)
    await julian.inbox.mark(other.id)
    const start = (await julian.inbox.items()).cursor
    await ada.reply(root.id, 'four')
    await julian.inbox.mark(other.id, { unread: true })
    await julian.inbox.mark(root.id)
    const each = async (after: string) => (await julian.inbox.poll({ after })).events.map((event) => (event.type === 'inbox.item' ? { thread: event.item.thread, change: event.change, cursor: event.cursor } : event))
    const all = await each(start)
    expect(all).toMatchObject([{ thread: root.id, change: 'arrived' }, { thread: other.id, change: 'unread' }])
    expect(Number(all[0]!.cursor)).toBeLessThan(Number(all[1]!.cursor))
    expect(await each(all[0]!.cursor)).toMatchObject([{ thread: other.id, change: 'unread' }, { thread: root.id, change: 'read' }])
    expect(await each(all[1]!.cursor)).toMatchObject([{ thread: root.id, change: 'read' }])
  })

  it('tells nothing past where a read of many changes stopped: what arrived after it is told by the read that goes on from there', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    const other = await ada.post('dev', `@[${JULIAN}] another`)
    await julian.inbox.mark(root.id)
    await julian.inbox.mark(other.id)
    const { cursor } = await julian.inbox.items()
    // He changes one item, then the other more times than one read looks at, and only then a reply arrives in the first.
    await julian.inbox.mark(root.id, { unread: true })
    for (let n = 0; n < 100; n++) {
      await julian.inbox.mark(other.id, { unread: true })
      await julian.inbox.mark(other.id)
    }
    await ada.reply(root.id, 'two')
    await julian.inbox.mark(root.id)
    const first = await julian.inbox.poll({ after: cursor })
    expect(first.events.map((event) => event.type === 'inbox.item' && event.item.thread).sort()).toEqual([root.id, other.id].sort())
    // Each event stands at or before the page's own cursor, so going on from any of them skips nothing.
    for (const event of first.events) expect(Number(event.cursor)).toBeLessThanOrEqual(Number(first.cursor))
    // The read after it has the last of his changes to the other, and then the arrival.
    const second = await julian.inbox.poll({ after: first.cursor })
    expect(second.events).toMatchObject([
      { type: 'inbox.item', change: 'read', item: { thread: other.id } },
      { type: 'inbox.item', change: 'arrived', item: { thread: root.id } },
    ])
  })

  it('says an item was removed only to a caller that may read where it was', async () => {
    const board = testBoard()
    const { ada, claude } = await people(board)
    await claude.post('general', 'hello')
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    // Claude again, as a proxy holding its token narrows it: to another channel, and to this one.
    const narrowed = async (can: string) => createBoardClient({ url: BOARD_URL, token: await personToken('u_julian'), fetch, profile: 'claude', headers: { 'x-board-can': can } })
    const root = await ada.post('dev', `@[${CLAUDE}] one`)
    const { cursor } = await claude.inbox.items()
    await claude.inbox.remove(root.id)
    expect((await (await narrowed('ops=read')).inbox.poll({ after: cursor })).events).toEqual([])
    expect((await (await narrowed('dev=read')).inbox.poll({ after: cursor })).events).toMatchObject([{ type: 'inbox.removed', thread: root.id }])
  })

  it('a request narrowed with `can` passes over nothing its profile may read: what it hides is there for one that isn’t narrowed', async () => {
    const board = testBoard()
    const { ada, claude } = await people(board)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const narrowed = createBoardClient({ url: BOARD_URL, token: await personToken('u_julian'), fetch, profile: 'claude', headers: { 'x-board-can': 'ops=read' } })
    const root = await ada.post('dev', `@[${CLAUDE}] one`)
    // Narrowed to another channel, it's shown none of it, and takes it in all the same: it's Claude's, by what Claude may read.
    expect((await narrowed.inbox.items()).items).toEqual([])
    expect(await glance(claude)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
  })

  it('gives a caller narrowed with `can` the inbox of the profile it writes as, and none when it names no profile', async () => {
    const board = testBoard()
    const { julian, ada, claude } = await people(board)
    await claude.post('general', 'hello')
    const root = await ada.post('dev', `@[${JULIAN}] @[${CLAUDE}] one for each`)
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => board.fetch(new Request(input, init))) as typeof globalThis.fetch
    const narrowed = async (profile: string | null) => createBoardClient({ url: BOARD_URL, token: await personToken('u_julian'), fetch, profile, headers: { 'x-board-can': 'dev=read' } })
    // As Julian himself, narrowed, it would be reading his own inbox: every part of it is refused.
    const me = await narrowed(null)
    const refused = { status: 403, code: 'forbidden' }
    await expect(me.inbox.items()).rejects.toMatchObject(refused)
    await expect(me.inbox.poll()).rejects.toMatchObject(refused)
    await expect(me.inbox.add(root.id)).rejects.toMatchObject(refused)
    await expect(me.inbox.mark(root.id)).rejects.toMatchObject(refused)
    await expect(me.inbox.snooze(root.id, null)).rejects.toMatchObject(refused)
    await expect(me.inbox.remove(root.id)).rejects.toMatchObject(refused)
    await expect(me.inbox.follow({ channel: 'dev' })).rejects.toMatchObject(refused)
    await expect(me.inbox.unfollow({ channel: 'dev' })).rejects.toMatchObject(refused)
    await expect(me.inbox.follows()).rejects.toMatchObject(refused)
    const stream = me.inbox.events()[Symbol.asyncIterator]()
    await expect(stream.next()).rejects.toMatchObject(refused)
    // His inbox is as it was.
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    // As his agent, narrowed the same way, it has the agent's own.
    const agent = await narrowed('claude')
    expect(await glance(agent)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
    expect(await agent.inbox.mark(root.id)).toMatchObject({ reader: CLAUDE, unread: 0 })
    expect(await glance(julian)).toEqual([{ thread: root.id, message: null, reasons: ['mention'], unread: 1 }])
  })

  it('holds a read until the next change, and answers nothing when none comes', async () => {
    const { julian, ada } = await people()
    const waiting = julian.inbox.wait({}, { timeout: '5s' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    expect(await waiting).toMatchObject({ type: 'inbox.item', item: { thread: root.id } })
    expect(await julian.inbox.wait({}, { timeout: 100 })).toBeNull()
  })

  it('follows an agent’s own inbox in its stream, and nothing of its person’s', async () => {
    const { julian, ada, claude } = await people()
    await claude.post('general', 'hello')
    await julian.post('general', 'hello')
    const controller = new AbortController()
    const seen: string[] = []
    const following = (async () => {
      for await (const event of claude.inbox.events({}, { signal: controller.signal })) {
        if (event.type === 'inbox.item') seen.push(`${event.item.reader} ${event.item.thread}`)
        if (seen.length === 2) controller.abort()
      }
    })()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const first = await ada.post('dev', `@[${CLAUDE}] can you look?`)
    await ada.post('dev', `@[${JULIAN}] and you?`)
    const second = await ada.post('dev', `@[${CLAUDE}] and this?`)
    await following
    expect(seen).toEqual([`${CLAUDE} ${first.id}`, `${CLAUDE} ${second.id}`])
  })

  it('says a snooze is over to whoever is waiting when its time comes', async () => {
    const { julian, ada } = await people()
    const root = await ada.post('dev', `@[${JULIAN}] one`)
    // Long enough that the read after it comes first, however busy the runner.
    await julian.inbox.snooze(root.id, new Date(Date.now() + 2000).toISOString())
    const { cursor } = await julian.inbox.items()
    const woke = await julian.inbox.poll({ after: cursor, wait: 10 })
    expect(woke.events).toMatchObject([{ type: 'inbox.item', item: { thread: root.id, snoozed: null } }])
  }, 15_000)
})

describe('an inbox on a board with a scheduler', () => {
  it('has a message as soon as its post has answered', async () => {
    const board = localBoard()
    try {
      const { julian, ada } = await people(board)
      await julian.inbox.follow({ channel: 'dev' })
      const posted: string[] = []
      for (const text of ['one', 'two', 'three']) posted.push((await ada.post('dev', text)).id)
      expect((await glance(julian)).map((item) => item.thread)).toEqual(posted.reverse())
    } finally {
      await board.close()
    }
  })
})
