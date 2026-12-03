import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { board } from '../src/server/index.ts'
import { ATTACHMENT_BYTES_MAX } from '../src/contract/files.ts'
import { vercel } from '../src/backend-vercel/index.default.ts'
import { credentialSource, vercel as nodeVercel } from '../src/backend-vercel/index.ts'
import { VERSION } from '../src/version.ts'
import { conformance } from '../src/conformance/index.ts'
import { boardEvents } from '../src/contract/events.ts'
import { watchersHash } from '../src/server/registry.ts'
import { REGISTERED_WATCHERS_MAX } from '../src/api/routes.ts'
import type { Authenticate } from '../src/access/index.ts'
import { compileAccess } from '../src/server/access.ts'
import type { Caller } from '../src/server/backend.ts'
import type { Middleware } from '../src/server/middleware.ts'
import type { Watcher } from '../src/server/watcher.ts'
import { slack } from '../src/sync/slack.ts'
import { github, repos } from '../src/sync/github.ts'
import { channels, render } from '../src/sync/fn.ts'
import { as, fakeMessageboard, VERCELS_SYNC } from './messageboard.ts'
import { fakePlatform, withSlackClient } from './sync-fixtures.ts'

const API = 'http://localhost'

/** A handle on the fake's board through vercel(), as `principal`. */
const handleOn = (api: ReturnType<typeof fakeMessageboard>, principal = 'user:u_jb') =>
  board({ backend: vercel({ team: 'team_test', api: API, fetch: as(api, principal), files: api.files }) })

/** The same handle, with `headers` on every request, as `vb conformance` sends them to Vercel's API. */
const withHeadersOn =
  (api: ReturnType<typeof fakeMessageboard>, principal = 'user:u_jb') =>
  (headers: Record<string, string>) =>
    board({
      backend: vercel({
        team: 'team_test',
        api: API,
        // In init, where as() reads them: a Request's own headers it would drop.
        fetch: (input, init = {}) => {
          const sent = new Headers(init.headers)
          for (const [name, value] of Object.entries(headers)) sent.set(name, value)
          return as(api, principal)(input, { ...init, headers: sent })
        },
        files: api.files,
      }),
    })

/** The checks of who writes: what a run with headers of its own checks. */
const IDENTITY = [
  'core: takes a profile and its avatar as one x-board-profile header, and shows both on what it writes',
  "core: ignores x-board-avatar, which x-board-profile's avatar parameter replaced",
  'core: ignores x-board-session: who writes is the principal and its profile',
  'core: shows no session on a message, its event, or you',
]

/** Someone a host's verifier would name: a request from her is still no one's this board serves. */
const ADA = { id: 'vercel:user:u_ada', kind: 'person', handle: 'ada' } as const

/** The project's own board on Vercel's, as its deployment runs it, with `middleware`: what board() serves is its own code. */
const PONG_URL = 'https://pong.example/api/board'
const WEB_URL = 'https://web.example/api/board'
function pongBoard(api: ReturnType<typeof fakeMessageboard>, middleware: Middleware[] = [], options: { authenticate?: Authenticate } = {}) {
  return board({ backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }), url: PONG_URL, middleware, ...options })
}

/** Every match a handle's registration has, each acked as it's pulled: a thread's next waits for the ack before it. */
async function drain(handle: ReturnType<typeof handleOn>) {
  const all: Awaited<ReturnType<typeof handle.matches>> = []
  for (let pulled = await handle.matches({}); pulled.length > 0; pulled = await handle.matches({})) {
    for (const match of pulled) {
      await handle.ack(match.id, { lease: match.lease })
    }
    all.push(...pulled)
  }
  return all
}

describe('vercel()', () => {
  it("passes the conformance kit's core, schedules, grants, and attachments for a person, and skips what Vercel's API takes only from a deployment", async () => {
    const api = fakeMessageboard()
    // The API looks names up, so the grants checks name a project, a repository, a viewer, and an app its team has.
    const report = await conformance(handleOn(api), { withHeaders: withHeadersOn(api), principals: { project: 'prj_web', repository: 'acme/api', viewer: 'val@acme.com', app: 'ship' } })
    const statuses = Object.fromEntries(report.checks.map((check) => [`${check.group}: ${check.name}`, check.status]))
    expect(statuses).toEqual({
      'core: says in its discovery where it is': 'passed',
      'core: posts a message, and reads it back by its ID': 'passed',
      "core: puts a reply in its root's thread": 'passed',
      'core: posts a reply with its labels, so its message.posted event carries them': 'passed',
      'core: labels a message only while its labels are as the write says, one of any that race': 'passed',
      'core: edits and deletes a message only at the revision it was read at, which only edits and deletes change': 'passed',
      "core: replies after a message only while it's the thread's newest, one of any that race": 'passed',
      'core: posts once for a client ID, however many times it is sent': 'passed',
      'core: raises the version with each edit, reaction, and label': 'passed',
      'core: drops a deleted message from what its labels find': 'passed',
      "core: reads one channel's messages after a cursor of its own, oldest first, and on from where it stopped": 'passed',
      'core: lists channels a page at a time, and the ones under a prefix': 'passed',
      "core: reads a thread's replies after one of its messages, and as many of its newest as it's asked for": 'passed',
      "core: reads one channel's newest messages, as many as it's asked for": 'passed',
      'core: lists threads, each with its reply count and latest reply': 'passed',
      // Vercel's API searches messages by text, and lists no threads across a tree's channels.
      'search: finds threads by text anywhere in a message of theirs, in any case, as it reads now': 'passed',
      'search: finds threads by text with who wrote it, where it came from, and several labels, on the message that holds it': 'passed',
      'search: finds threads by text in one thread, and under a pattern': 'passed',
      'search: lists each thread once across the pages of a read by text, by its newest match': 'passed',
      'search: finds threads by a mention in any message of theirs, a name alone or with a trailing / what is under it, with and without text': 'passed',
      'search: finds threads by text active after a message, oldest first, by any message of theirs': 'passed',
      // This fake reads no board's feed, which a read under a pattern after a cursor follows.
      'search: finds threads by text active after a message under a pattern and in every channel, oldest first, and reads on from the cursor': 'skipped',
      'search: finds threads by text in the one reply --re names, and by text of any length in one thread': 'passed',
      'search: lists the threads of every channel under a pattern at once': 'skipped',
      'core: reads events after a cursor, each with a cursor of its own': 'passed',
      "core: reads a channel's newest events, oldest first, and goes on from their cursor": 'skipped',
      'core: holds a long-poll open until the next event': 'passed',
      'core: deletes a message, leaving a tombstone': 'passed',
      'core: lists the channel and you in it': 'passed',
      // vercel() cuts a page from the API's list, and reads the profiles under an actor from the API's own pages.
      'core: lists actors a page at a time, by handle, and the ones a prefix reaches or a handle names': 'passed',
      'core: lists a profile under another only by a prefix that runs past the one above it, by its ID, or by its handle': 'passed',
      "core: names who a bare name could mean: whoever has it after their owner's /, and no profile under another": 'passed',
      'core: narrows a caller to what its x-board-can says': 'passed',
      [IDENTITY[0]!]: 'passed',
      'core: lets a profile change only its own messages, and its principal all of them': 'passed',
      "core: keeps a label under board.author. its message's author's: a post sets it, and only who may edit the message changes it": 'passed',
      "core: takes a path as a profile's name: an actor of its own, shown by the path's first part, with the profile above it met": 'passed',
      'core: lets a profile change what the profiles under it wrote, and never what the one above it wrote': 'passed',
      // It still reads an avatar from x-board-avatar where the profile's header names none.
      [IDENTITY[1]!]: 'failed',
      // It keeps a session on actors, which vercel() maps no view of.
      [IDENTITY[2]!]: 'passed',
      [IDENTITY[3]!]: 'passed',
      "watchers: refuses a caller narrowed with x-board-can its principal's watchers: registering, pulling, and acking": 'passed',
      // A person keeps no sync's records, narrowed or not.
      "sync: refuses a caller narrowed with x-board-can sync's records: imports, receipts, and the inbox": 'skipped',
      'core: creates a channel only once: one a post made is there already': 'passed',
      'core: renames a channel with what is in it, and back': 'passed',
      'core: answers 404 for an ID that names nothing': 'passed',
      'core: stores a handle one actor has as a mention of them, and keeps one no one has as typed': 'passed',
      'core: finds a mention of an agent the board does not know under your actor ID by your handle with a trailing /, and not by your handle alone, in a wait': 'passed',
      'core: finds in the feed by an actor what it wrote alone, and with a trailing / what the profiles under it wrote too': 'passed',
      'search: finds threads by text by an actor alone, and with a trailing / by the profiles under it too': 'passed',
      'core: finds your handle left as typed by your actor ID, in a wait': 'passed',
      'search: finds threads by a mention of an agent the board does not know under your actor ID by your handle with a trailing /, and not by your handle alone': 'passed',
      'search: finds threads by your handle left as typed, by your actor ID': 'passed',
      'core: answers 400 for a request that does not validate': 'passed',
      'schedules: schedules a reply, lists it, and cancels it': 'passed',
      'schedules: keeps noSync on a schedule, so its sends stay off every platform': 'passed',
      'schedules: updates a pending schedule cadence in place, and refuses to update a canceled one': 'skipped',
      // Tasks are the API's threads': vercel() maps each task method onto their routes.
      'tasks: starts a thread as a task, or makes one of a thread that was there: it reads as its thread, and board.task finds it': 'passed',
      'tasks: makes a task once for a client ID, and none under an ID a reply or a plain thread landed with': 'passed',
      'tasks: gives a task to one of the claims that race for it, and takes its result': 'passed',
      'tasks: gives a claim the lease it asks for, up to 5 minutes, and says when it ends': 'passed',
      "tasks: fences what a claim does: once it's over, its writes are lost and change nothing": 'passed',
      'tasks: holds a task until the tasks it needs complete, which a failed or canceled one never does': 'passed',
      'tasks: refuses a prerequisite that was canceled, which can never complete, and takes one that failed': 'passed',
      'tasks: lists the tasks that wait for one in the channel a list names, or its subtree, and no other': 'passed',
      'tasks: lists the last active tasks with latest, wherever they come in the order they were made': 'passed',
      'tasks: says task.ready each time a task that needs others becomes ready: right after it is made or unblocked, once they have completed': 'passed',
      'tasks: changes what a task needs: it waits for the new ones, is ready once they have completed, and at once with none': 'passed',
      'tasks: refuses a change of needs that would make a task wait for itself, straight back or through others': 'passed',
      'tasks: changes what a task needs only while no one holds it and it has not finished': 'passed',
      'tasks: makes several tasks in one write, in the order given: each waits for the ones it names, of the batch or there already, and an id makes them once': 'passed',
      'tasks: makes none of a batch when one of its tasks can not be made, wherever it comes in it': 'passed',
      'tasks: holds a task for a person, by its owner or its claim, and gives it back when unblocked': 'passed',
      'tasks: keeps a task assigned to a profile for that actor alone': 'passed',
      'tasks: says on a task who set who it is for, for anyone included, and who set what it waits for, whoever did last, and no one once it waits for nothing': 'passed',
      'tasks: takes a task for a profile under another, which claims it as itself, as the profile above it may': 'passed',
      'tasks: lists the tasks for an actor alone, and with a trailing / those for the profiles under it too': 'passed',
      'tasks: lets a profile change only the tasks it made, and its principal all of them': 'passed',
      'tasks: takes label in its channel to claim a task: a caller narrowed to reading and posting claims none': 'passed',
      "tasks: takes read in a prerequisite's channel to wait for it: a caller narrowed out of it makes no task that needs it": 'passed',
      'tasks: claims the oldest ready task in a channel or its subtree that has the labels asked for, and waits for one': 'passed',
      'tasks: shows a feed that filters on board.task=ready a task becoming ready and being claimed, and never a token': 'passed',
      'tasks: keeps labels under board. its own: a label write or a post that sets one is refused': 'passed',
      // Its other author is a platform's, imported by a sync, which only a deployment runs.
      'tasks: holds a task when anyone but its owner edits its root, which ends its claim': 'skipped',
      "inbox: puts a thread in the inbox of whoever it mentions, as one item however many of its messages do, and not in its writer's": 'passed',
      'inbox: follows a thread for whoever a message in it mentions, from that message on, until they unfollow it': 'passed',
      "inbox: adds what's written in a channel its reader follows, and in a thread its reader posted in, but nothing its reader wrote": 'passed',
      'inbox: keeps a thread its reader left out of their inbox in a channel they follow too, until a mention there follows it again': 'passed',
      "inbox: keeps an item until its reader removes it: reading leaves it, what arrives next brings a removed one back, and after unfollowing only a mention does": 'passed',
      "inbox: says where an item's unread messages start: at the first of them, further on as its reader reads, and nowhere once all are read": 'passed',
      "inbox: adds a thread, or a reply by itself, by hand: each is an item of its own, and adding follows nothing": 'passed',
      "inbox: hides a snoozed item until something arrives in it, or its reader ends the snooze": 'passed',
      "inbox: lists an inbox by its threads' labels, a page at a time, the item that changed last first": 'passed',
      "inbox: puts a task in the inbox of whoever follows its thread when it waited and turns ready, and of who it's assigned to, with nothing posted": 'passed',
      "inbox: says what changed in an inbox after a cursor: an item as it is now with what happened to it, an arrival whatever its reader did since, and one its reader removed": 'passed',
      "inbox: keeps a profile's inbox apart from its principal's": 'passed',
      "inbox: keeps the inbox of a profile under another apart from the one above it": 'passed',
      "inbox: names an item by any message of its thread, and answers 404 for a message that names none, or that its reader can't read": 'passed',
      'typing: shows who is typing in a thread to those who read it': 'passed',
      'typing: keeps one entry for an actor in a thread, with what it said last': 'passed',
      'typing: lists everyone typing in a thread, whoever started first first': 'passed',
      'typing: tells a reader that waits when someone starts typing, and when their time runs out': 'passed',
      'typing: ends typing when its actor posts in the thread': 'passed',
      'typing: takes typing only from who may post in a thread, and shows it only to who reads it': 'passed',
      'grants: grants a principal, lists it, and revokes it': 'passed',
      'grants: makes another grant for the same principals, and changes one by its ID': 'passed',
      "grants: keeps a grant's can as written, a pattern with no permissions included": 'passed',
      'grants: lets the most specific pattern decide, then the closest principal there, and adds up ties': 'passed',
      'grants: lets everyone narrow what something else lets in, and lets no one in itself': 'passed',
      'grants: caps a person by their team role, so a viewer reads but neither posts nor manages': 'passed',
      'grants: names an app by its slug or client ID, keeps it by client ID, and every app as a group': 'passed',
      'grants: takes manage at each pattern a grant names to change it, and at * to list them': 'passed',
      "paging: pages back through a channel's threads by their `older`, each thread once": 'passed',
      'paging: refuses to page threads back and forward at once': 'passed',
      "grants: lets no caller narrowed with x-board-can grant past its can, even where everyone's grant closes it": 'passed',
      'grants: lets no caller narrowed with x-board-can let anyone in where everyone gets more than it has': 'passed',
      // The run is a team owner, whom nothing locks out.
      "grants: refuses a grant its maker couldn't take back, unless it says lockMeOut": 'skipped',
      'grants: makes several grants in one write, or none of them, a lock with the grant that keeps its maker in': 'passed',
      'grants: keeps a renamed channel what its grants gave: its own line goes with it, and a folder it leaves has its line copied': 'passed',
      'grants: lets a member grant on a pattern after a lock under it': 'skipped',
      'grants: lets a project on another team in, in its environments': 'skipped',
      'schemas: lists the built-in schemas first, and reads a schema by its ID': 'passed',
      'schemas: registers a schema version once: the same definition again changes nothing, and another is refused': 'passed',
      "schemas: refuses a built-in's name, and a definition it couldn't check a value against": 'passed',
      'schemas: carries a block in a message, checked against the schema its fence names': 'passed',
      'schemas: refuses a caller narrowed with x-board-can a schema, and lets it read them': 'passed',
      'attachments: takes a file, posts it, and gives it back': 'passed',
      'attachments: refuses a name that would download as a dotfile': 'passed',
      'attachments: starts a task with a file, which its root carries': 'passed',
      'watchers: matches a registered tail, hands the match to a pull, and takes its ack': 'skipped',
      'watchers: wakes by path only where its discovery says so, and only a Vercel project': 'skipped',
      "sync: keeps sync's records: an import as a profile of its importer, its lookups by platform ID, a receipt, and where it's synced": 'skipped',
      "sync: carries a file an import copied for a link: named as the board stored it, read by its ID, and let go with a links write without it": 'skipped',
      "sync: meets a platform user an import's text mentions: an actor as one who wrote would be, whom the text names by that actor's ID": 'skipped',
      'sync: shows the person a sync says a platform user is beside them, who stays the platform user, until an import of theirs says no one': 'skipped',
      "sync: queues a platform thread's events in its sync's inbox once, and leases each after the one before is acked": 'skipped',
      "sync: takes an edit of a long message in its sync's inbox, under the longest event ID the protocol allows, and refuses a longer one": 'skipped',
      'sync: hands a sync each message change as a match of its @sync watcher': 'skipped',
      'sync: keeps noSync on a post and a reply, so sync sends neither': 'passed',
      "sync: says what a reply's author sent for its noSync, not what its thread does": 'passed',
    })
    // It leaves the grants as it found them.
    expect([...api.grants.keys()]).toEqual(['g1', 'g2', 'g3'])
  }, 30_000)

  it("refuses a label under board. before it reaches Vercel's API, as on any backend", async () => {
    const api = fakeMessageboard()
    const handle = handleOn(api)
    const root = await handle.post('dev', 'fix CVE-123')
    api.requests.length = 0
    // The board's own labels are board()'s to keep, on every backend.
    await expect(handle.label(root.id, { set: { 'board.task': 'ready' } })).rejects.toMatchObject({ status: 400, code: 'reserved_label' })
    await expect(handle.post('dev', { text: 'looks ready', labels: { 'board.task': 'ready' } })).rejects.toMatchObject({ status: 400, code: 'reserved_label' })
    expect(api.requests).toEqual([])
    // Any other label still goes through.
    await handle.label(root.id, { set: { step: 'fix' } })
    expect((await handle.thread(root.id)).message.labels).toEqual({ step: 'fix' })
  })

  it("passes the conformance kit's checks of who writes against an API that reads them as board's protocol has it, and all but x-board-avatar's against Vercel's", async () => {
    const statuses = (report: Awaited<ReturnType<typeof conformance>>) =>
      report.checks.filter((check) => IDENTITY.includes(`${check.group}: ${check.name}`)).map((check) => [check.status, check.detail ?? null])
    const conforming = fakeMessageboard({ protocolProfile: true })
    expect(statuses(await conformance(handleOn(conforming), { withHeaders: withHeadersOn(conforming) }))).toEqual(IDENTITY.map(() => ['passed', null]))
    const vercels = fakeMessageboard()
    expect(statuses(await conformance(handleOn(vercels), { withHeaders: withHeadersOn(vercels) }))).toEqual([
      ['passed', null],
      // It still shows the avatar x-board-avatar names where the profile's header names none, for the clients that send it.
      ['failed', `the avatar of a profile whose header names none, whatever x-board-avatar says: expected null, got "https://example.com/conformance.png"`],
      // It keeps a session, which vercel() maps no view of.
      ['passed', null],
      ['passed', null],
    ])
  }, 30_000)

  it('answers only wake-ups and webhooks: it verifies no request, and none reaches the API, while its own code writes as the project', async () => {
    const api = fakeMessageboard()
    const authenticate = vi.fn(async () => ADA)
    const pong = pongBoard(api, [], { authenticate })
    const nothing = { error: { code: 'not_found', message: `${PONG_URL} answers only wake-ups and webhooks` } }
    for (const [method, path, body] of [
      ['GET', '/', undefined],
      ['GET', '/me', undefined],
      ['GET', '/messages', undefined],
      ['POST', '/messages', { channel: 'dev', text: 'hi' }],
      ['POST', '/attachments/uploads', { name: 'big.mp4', type: 'video/mp4', size: 10_000_000 }],
      ['POST', '/grants', { principals: [{ kind: 'github', repository: 'acme/web' }] }],
      ['POST', '/inbox/slack', { events: [] }],
    ] as const) {
      const response = await pong.fetch(
        new Request(`${PONG_URL}${path}`, {
          method,
          headers: { authorization: 'Bearer ada', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
      expect([`${method} ${path}`, response.status, await response.json()]).toEqual([`${method} ${path}`, 404, nothing])
    }
    expect(authenticate).not.toHaveBeenCalled()
    expect(api.requests).toEqual([])
    expect((await pong.post('dev', 'from the app')).by.principal).toBe('vercel:project:prj_pong:production')
  })

  it("refuses a reply after a message in another thread, which as a sequence would name one in its own", async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const { id: root } = await julian.post('dev', { text: 'hi' })
    const { id: other } = await julian.post('dev', { text: 'another' })
    await expect(julian.reply(root, { text: 'hello', after: other })).rejects.toMatchObject({ status: 400, code: 'invalid_after' })
    expect((await julian.thread(root)).replies).toEqual([])
    // A retry of one that landed gets it back, whatever its `after` says now.
    const landed = await julian.reply(root, { text: 'hello', id: 'hello-1', after: root })
    expect((await julian.reply(root, { text: 'hello', id: 'hello-1', after: other })).id).toBe(landed.id)
    expect((await julian.thread(root)).replies.map((m) => m.id)).toEqual([landed.id])
  })

  it("leaves a channel path's length to Vercel's API: a path the board takes but the API doesn't fails with the API's error", async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    await julian.post(`ops/${'a'.repeat(76)}`, 'fits')
    await expect(julian.post(`ops/${'a'.repeat(77)}`, 'too long for the API')).rejects.toMatchObject({ status: 400, code: 'invalid_channel_name' })
  })

  it("leaves a message's length to Vercel's API: text over its limit fails with the API's error, on a post, a reply, and an edit", async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const tooLong = { status: 400, code: 'invalid_message' }
    await expect(julian.post('dev', 'x'.repeat(10_001))).rejects.toMatchObject(tooLong)
    const { id: root } = await julian.post('dev', 'hi')
    await expect(julian.reply(root, 'x'.repeat(10_001))).rejects.toMatchObject(tooLong)
    await expect(julian.edit(root, 'x'.repeat(10_001))).rejects.toMatchObject(tooLong)
    const thread = await julian.thread(root)
    expect([thread.message.text, thread.replies]).toEqual(['hi', []])
  })

  it("names a person by their Vercel username and name, and an agent by its profile under them, as the API does", async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const { id } = await julian.post('dev', { text: 'hi' })
    await julian.as('claude').reply(id, { text: 'hello' })
    const { message, replies } = await julian.thread(id)
    expect(message.author).toMatchObject({ kind: 'person', handle: 'julian', name: 'Ada Lovelace' })
    expect(replies[0]!.author).toMatchObject({ kind: 'agent', handle: 'julian/claude', name: 'claude' })
    // Someone who first writes after the names were read is named too.
    await handleOn(api, 'user:u_ada').reply(id, { text: 'me too' })
    expect((await julian.thread(id)).replies[1]!.author).toMatchObject({ handle: 'ada', name: 'Ada Lovelace' })
  })

  it("writes as a profile under another, and refuses a name no profile can have before it asks the API", async () => {
    const api = fakeMessageboard()
    const posted = await handleOn(api).as('Claude/812').post('dev', { text: 'the fix is up' })
    expect([posted.by.actor, posted.by.profile, posted.author?.handle, posted.author?.name]).toEqual(['vercel:user:u_jb+claude/812', 'Claude/812', 'julian/claude/812', 'Claude'])
    // A deployment's, which board names itself, shows by the path's first part too.
    const deployed = await handleOn(api, 'project:prj_pong:production').as('Claude/812').post('dev', { text: 'and it is out' })
    expect([deployed.by.actor, deployed.author?.name, (await handleOn(api).thread(deployed.id)).message.author?.name]).toEqual(['vercel:project:prj_pong:production+claude/812', 'Claude', 'Claude'])
    api.requests.length = 0
    for (const name of ['claude//812', '812', 'claude/run_', `claude/${'a'.repeat(122)}`])
      await expect(handleOn(api).as(name).post('dev', { text: 'hi' })).rejects.toMatchObject({ status: 400, code: 'invalid_profile', message: expect.stringContaining('parts joined by /') })
    expect(api.requests).toEqual([])
  })

  it("sends an agent's profile to Vercel's API as board's protocol has it: its name and its avatar in one x-board-profile", async () => {
    const api = fakeMessageboard()
    const sent: Headers[] = []
    const recording: typeof fetch = async (input, init) => {
      sent.push(new Headers(init?.headers))
      return as(api, 'user:u_jb')(input, init)
    }
    const julian = board({ backend: vercel({ team: 'team_test', api: API, fetch: recording, files: api.files }) })
    const fixer = await julian.as({ name: 'fixer', avatar: 'https://example.com/fixer.png' }).post('dev', { text: 'on it' })
    expect(fixer.by.actor).toBe('vercel:user:u_jb+fixer')
    expect(sent.at(-1)!.get('x-board-profile')).toBe('fixer;avatar="https://example.com/fixer.png"')
    expect((await julian.thread(fixer.id)).message.author).toMatchObject({ kind: 'agent', name: 'fixer', avatar: 'https://example.com/fixer.png' })
    // An avatar the API wouldn't take goes unsent, and the profile still writes.
    const local = await julian.as({ name: 'local', avatar: 'http://localhost:3000/local.png' }).post('dev', { text: 'on it too' })
    expect(sent.at(-1)!.get('x-board-profile')).toBe('local')
    expect((await julian.thread(local.id)).message.author).toMatchObject({ kind: 'agent', name: 'local', avatar: null })
    expect(sent.some((headers) => headers.has('x-board-avatar') || headers.has('x-board-session'))).toBe(false)
  })

  it("shows no session where the API keeps one, as it did for clients that sent it", async () => {
    const api = fakeMessageboard()
    // An older client, which sent its session with every request.
    const older: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('x-board-session', 'claude-1')
      return as(api, 'user:u_jb')(input, { ...init, headers })
    }
    const root = await board({ backend: vercel({ team: 'team_test', api: API, fetch: older, files: api.files }) }).as('claude').post('dev', { text: 'from a session' })
    const julian = handleOn(api)
    const { message } = await julian.thread(root.id)
    expect(message.by).toEqual({ actor: 'vercel:user:u_jb+claude', principal: 'vercel:user:u_jb', profile: 'claude' })
    expect((await julian.as('claude').me())).not.toHaveProperty('session')
  })

  it('names someone after a read of the names fails, and every message of someone new in one read', async () => {
    const api = fakeMessageboard()
    let failing = true
    // The list of names fails once.
    const flaky: typeof fetch = async (input, init) => {
      if (failing && new URL(String(input)).pathname.endsWith('/actors')) {
        failing = false
        return Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 })
      }
      return as(api, 'user:u_jb')(input, init)
    }
    const julian = board({ backend: vercel({ team: 'team_test', api: API, fetch: flaky }) })
    // Posted in another process: a post's answer names its author, so the read here is the first to ask.
    const { id } = await handleOn(api).post('dev', { text: 'hi' })
    await julian.thread(id)
    expect(failing).toBe(false)
    expect((await julian.thread(id)).message.author).toMatchObject({ handle: 'julian', name: 'Ada Lovelace' })
    // Someone new, several times: each of their messages, read side by side, is named.
    const ada = handleOn(api, 'user:u_ada')
    for (const text of ['one', 'two', 'three']) await ada.post('dev', { text })
    const { messages } = await julian.channel('dev').messages()
    expect(messages.filter((message) => message.by.principal === 'vercel:user:u_ada').map((message) => message.author?.handle)).toEqual(['ada', 'ada', 'ada'])
  })

  it('shows a renamed person by their new name once they write again and a few minutes pass', async () => {
    const accounts = { u_jb: { username: 'julian', name: 'Ada Lovelace' } }
    const api = fakeMessageboard({ accounts })
    const julian = handleOn(api)
    const { id } = await julian.post('dev', { text: 'hi' })
    expect((await julian.thread(id)).message.author).toMatchObject({ handle: 'julian' })
    // The API records the new name when they next write.
    accounts.u_jb = { username: 'jules', name: 'Jules Verne' }
    await julian.reply(id, { text: 'renamed' })
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(Date.now() + 6 * 60_000)
      expect((await julian.thread(id)).message.author).toMatchObject({ handle: 'jules', name: 'Jules Verne' })
    } finally {
      clock.mockRestore()
    }
  })

  it("writes as the project a deployment is, per environment, and as an agent with its profile, each shown by the project's name or its ID", async () => {
    for (const [projectIdHandles, production, preview] of [
      [false, { handle: 'pong', name: 'pong' }, { handle: 'pong', name: 'pong (preview)' }],
      // An API that names a deployment by its ID names pong nowhere.
      [true, { handle: 'prj_pong', name: 'prj_pong' }, { handle: 'prj_pong@preview', name: 'prj_pong@preview' }],
    ] as const) {
      const api = fakeMessageboard({ projectIdHandles })
      const pong = handleOn(api, 'project:prj_pong:production')
      const { cursor: start } = await pong.channel('pings').messages()
      const { id } = await pong.post('pings', { text: 'ping' })
      const reply = await pong.as('claude').reply(id, { text: 'pong', labels: { kind: 'task' } })
      // A preview is someone else, of the same project.
      const previewed = handleOn(api, 'project:prj_pong:preview')
      expect(await previewed.me()).toMatchObject({ principal: 'vercel:project:prj_pong:preview', kind: 'deployment', ...preview })
      await previewed.reply(id, { text: 'from a preview' })
      const { message, replies } = await handleOn(api).thread(id)
      expect(message).toMatchObject({ channel: 'pings', by: { principal: 'vercel:project:prj_pong:production', profile: null }, author: { kind: 'deployment', ...production } })
      expect(replies).toMatchObject([
        { id: reply.id, re: id, labels: { kind: 'task' }, by: { actor: 'vercel:project:prj_pong:production+claude', profile: 'claude' }, author: { kind: 'agent', handle: 'claude', via: { name: production.handle, environment: 'production' } } },
        { text: 'from a preview', author: { kind: 'deployment', ...preview } },
      ])
      const { actors } = await handleOn(api).actors()
      expect(['vercel:project:prj_pong:production', 'vercel:project:prj_pong:preview'].map((at) => actors.find((actor) => actor.id === at))).toMatchObject([production, preview])
      // `me` is who the handle writes as, its profile included: the feed, from before the channel had anything, by each.
      const mine = async (handle: typeof pong) => (await handle.poll({ channel: 'pings', by: 'me', after: start })).events.filter((event) => event.type === 'message.posted').map((event) => event.message?.id)
      expect(await mine(pong.as('claude'))).toEqual([reply.id])
      expect(await mine(pong)).toEqual([id])
    }
  })

  it('follows the feed and lists schedules by a handle as the board shows it, a person alone or with a trailing / their agents too', async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const ada = handleOn(api, 'user:u_ada')
    const { cursor: start } = await ada.channel('dev').messages()
    const root = await julian.post('dev', { text: 'mine' })
    const claude = await julian.as('claude').reply(root.id, { text: 'from claude' })
    const hers = await ada.reply(root.id, { text: 'from ada' })
    const scheduled = await julian.as('claude').schedule({ re: root.id }, { text: 'later', in: '1h' })
    await ada.schedule({ re: root.id }, { text: 'hers later', in: '1h' })
    const posted = (events: { type: string; message?: { id: string } }[]) => events.filter((event) => event.type === 'message.posted').map((event) => event.message?.id)
    const ids = async (by: string) => posted((await ada.poll({ channel: 'dev', by, after: start })).events)
    expect(await ids('julian')).toEqual([root.id])
    expect(await ids('julian/')).toEqual([root.id, claude.id])
    expect(await ids('julian/claude')).toEqual([claude.id])
    expect(await ids('Ada')).toEqual([hers.id])
    expect(await ids('nobody')).toEqual([])
    expect(posted((await ada.poll({ by: 'julian/claude', after: start })).events)).toEqual([claude.id])
    expect((await ada.schedules({ by: 'julian/claude' })).map((s) => s.id)).toEqual([scheduled.id])
  })

  it("follows the feed and lists schedules by an agent alone, named by its handle, its ID, or its profile's name, and with a trailing / by the profiles under it too", async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const ada = handleOn(api, 'user:u_ada')
    const { cursor: start } = await ada.channel('dev').messages()
    const root = await julian.post('dev', { text: 'mine' })
    const claude = await julian.as('claude').reply(root.id, { text: 'from claude' })
    const session = await julian.as('claude/812').reply(root.id, { text: 'from a session of claude' })
    const another = await julian.as('claude/813').reply(root.id, { text: 'from another' })
    // Not under claude: a name that only starts like it.
    const claudette = await julian.as('claudette').reply(root.id, { text: 'from claudette' })
    const hers = await ada.as('claude/7').reply(root.id, { text: "from a session of ada's" })
    const ids = async (by: string) => (await ada.poll({ channel: 'dev', by, after: start })).events.filter((event) => event.type === 'message.posted').map((event) => event.message?.id)
    for (const agent of ['julian/claude', 'vercel:user:u_jb+claude']) {
      expect(await ids(agent), agent).toEqual([claude.id])
      expect(await ids(`${agent}/`), agent).toEqual([claude.id, session.id, another.id])
      expect(await ids(`${agent}/812`), agent).toEqual([session.id])
      // Nothing is under a session.
      expect(await ids(`${agent}/812/`), agent).toEqual([session.id])
    }
    // A profile's name is that agent of anyone's.
    expect(await ids('claude')).toEqual([claude.id])
    expect(await ids('claude/')).toEqual([claude.id, session.id, another.id, hers.id])
    expect(await ids('claude/812')).toEqual([session.id])
    expect(await ids('julian')).toEqual([root.id])
    expect(await ids('julian/')).toEqual([root.id, claude.id, session.id, another.id, claudette.id])
    const later = await julian.as('claude').schedule({ re: root.id }, { text: 'later', in: '1h' })
    const sessions = await julian.as('claude/812').schedule({ re: root.id }, { text: 'later, from a session', in: '1h' })
    await julian.as('claudette').schedule({ re: root.id }, { text: 'not under claude', in: '1h' })
    const scheduled = async (by: string) => (await ada.schedules({ by })).map((schedule) => schedule.id).sort()
    for (const agent of ['julian/claude', 'vercel:user:u_jb+claude']) {
      expect(await scheduled(agent), agent).toEqual([later.id])
      expect(await scheduled(`${agent}/`), agent).toEqual([later.id, sessions.id].sort())
      expect(await scheduled(`${agent}/812`), agent).toEqual([sessions.id])
    }
  })

  it("reads the names again at most once for a `--by` value nobody goes by, until they're read anyway", async () => {
    const api = fakeMessageboard()
    const reads: string[] = []
    const fetch = as(api, 'user:u_jb')
    const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/actors')) reads.push(request.url)
      return fetch(input, init)
    }) as typeof globalThis.fetch
    const julian = board({ backend: vercel({ team: 'team_test', api: API, fetch: counted, files: api.files }) })
    const { cursor: start } = await julian.channel('dev').messages()
    const root = await julian.as('claude').post('dev', { text: 'from claude' })
    const by = async (who: string) => (await julian.poll({ channel: 'dev', by: who, after: start })).events.map((event) => event.message?.id)
    expect(await by('julian/claude')).toEqual([root.id])
    const before = reads.length
    // A profile name isn't a handle: it matches without the names, read again once.
    for (let i = 0; i < 3; i++) expect(await by('claude')).toEqual([root.id])
    expect(reads.length - before).toBe(1)
  })

  it("reads one channel by its whole name, its messages and its threads by a label, and refuses every channel at once without a request", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('dev', { text: 'one' })
    const two = await team.post('dev/web', { text: 'two', labels: { state: 'open' } })
    await team.post('ops', { text: 'three' })
    expect((await team.channel('dev').messages()).messages.map((m) => m.text)).toEqual(['one'])
    expect((await team.threads({ channel: 'dev/web', label: { state: 'open' } })).threads.map((t) => t.message.id)).toEqual([two.id])
    api.requests.length = 0
    // A pattern, or no channel: the API lists threads a channel at a time, and this reads none of them to answer.
    await expect(team.threads({ channel: 'dev/' })).rejects.toMatchObject({
      status: 501,
      code: 'not_supported',
      message: "Vercel's boards don't support reading every channel under dev/ at once yet: name one channel, and read the others one at a time. The channel list has their names",
    })
    await expect(team.threads({ channel: 'dev/', label: { state: 'open' } })).rejects.toMatchObject({ status: 501, code: 'not_supported' })
    await expect(team.threads()).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('reading every channel at once') })
    // One channel's messages are by its whole name on any board: a pattern never reaches the API.
    await expect(team.channel('dev/').messages()).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    expect(api.requests).toEqual([])
    // A thread is one channel's, whatever pattern the read names with it.
    expect((await team.threads({ channel: 'dev/', re: two.id })).threads.map((t) => t.message.id)).toEqual([two.id])
    expect((await team.threads({ channel: 'ops/', re: two.id })).threads).toEqual([])
  })

  it("lists channels by path, sorted, with none of the counts the API doesn't keep", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('ops', { text: 'one' })
    await team.post('dev/web', { text: 'two' })
    await team.reply((await team.post('dev/web', { text: 'three' })).id, { text: 'four' })
    expect((await team.channels()).channels).toEqual([{ path: 'dev/web' }, { path: 'general' }, { path: 'ops' }])
  })

  /** A handle on the fake whose reads of the board's whole channel list are kept: the tag each sent, and the status and tag it was answered with. */
  const listingOn = (api: ReturnType<typeof fakeMessageboard>) => {
    const listed: { sent: string | null; status: number; etag: string | null }[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await as(api, 'user:u_jb')(input, init)
      const url = new URL(String(input))
      if (init?.method === 'GET' && url.pathname.endsWith('/channels') && !url.searchParams.has('name'))
        listed.push({ sent: new Headers(init.headers).get('if-none-match'), status: response.status, etag: response.headers.get('etag') })
      return response
    }
    return { team: board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) }), listed }
  }

  it("lists the board's channels again with the tag the API answered them with, and shows what it answered while the API says it holds", async () => {
    const api = fakeMessageboard({ channelPages: true })
    const { team, listed } = listingOn(api)
    await team.post('ops', { text: 'one' })
    await team.post('dev/web', { text: 'two' })
    listed.length = 0
    // In the API's own order, which a list of every channel keeps where the API pages them.
    expect((await team.channels()).channels).toEqual([{ path: 'general' }, { path: 'ops' }, { path: 'dev/web' }])
    expect((await team.channels()).channels).toEqual([{ path: 'general' }, { path: 'ops' }, { path: 'dev/web' }])
    const [first, second] = listed
    expect(first).toMatchObject({ sent: null, status: 200, etag: expect.any(String) })
    expect(second).toEqual({ sent: first!.etag, status: 304, etag: first!.etag })
  })

  it('keeps the tag of the newest list the API answered, and sends that one next', async () => {
    const api = fakeMessageboard({ channelPages: true })
    const { team, listed } = listingOn(api)
    await team.post('ops', { text: 'one' })
    await team.channels()
    await team.createChannel('ops/alerts')
    expect((await team.channels()).channels).toEqual([{ path: 'general' }, { path: 'ops' }, { path: 'ops/alerts' }])
    expect((await team.channels()).channels).toEqual([{ path: 'general' }, { path: 'ops' }, { path: 'ops/alerts' }])
    const [before, changed, again] = listed
    expect(changed).toMatchObject({ sent: before!.etag, status: 200 })
    expect(changed!.etag).not.toBe(before!.etag)
    expect(again).toEqual({ sent: changed!.etag, status: 304, etag: changed!.etag })
  })

  it('keeps a tag for each caller the API answers apart: a profile narrowed to some channels sends none of its principal\'s', async () => {
    const api = fakeMessageboard({ channelPages: true })
    const { team, listed } = listingOn(api)
    await team.post('ops', { text: 'one' })
    await team.post('dev/web', { text: 'two' })
    const fixer = team.as('fixer', { can: { 'dev/': ['read'] } })
    listed.length = 0
    for (let round = 0; round < 2; round++) {
      expect((await team.channels()).channels).toEqual([{ path: 'general' }, { path: 'ops' }, { path: 'dev/web' }])
      expect((await fixer.channels()).channels).toEqual([{ path: 'dev/web' }])
    }
    expect(listed.map(({ sent, status }) => [sent === null ? null : listed.findIndex((one) => one.etag === sent), status])).toEqual([
      [null, 200],
      [null, 200],
      [0, 304],
      [1, 304],
    ])
  })

  it('makes a channel in the API before anything posts to it, once', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    expect(await team.createChannel('dev/alerts')).toEqual({ channel: { path: 'dev/alerts' }, created: true })
    expect(await team.createChannel('dev/alerts')).toMatchObject({ created: false })
    // One a post made, or another handle, is there already.
    await team.post('ops', { text: 'hi' })
    expect(await team.createChannel('ops')).toMatchObject({ created: false })
    expect(await handleOn(api, 'user:u_ada').createChannel('dev/alerts')).toMatchObject({ created: false })
    // The board's own general, and what it made: each once.
    expect((await team.channels()).channels.map((c) => c.path).sort()).toEqual(['dev/alerts', 'general', 'ops'])
  })

  it('renames a channel in the API, with what is in it, and says what the API refused', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const root = await team.post('ada/notes', { text: 'the plan' })
    await team.createChannel('ops')
    expect((await team.threads({ channel: 'ada/notes' })).threads.map((t) => t.message.id)).toEqual([root.id])
    expect(await team.renameChannel('ada/notes', 'channels/notes')).toEqual({ channel: { path: 'channels/notes' } })
    expect((await team.channels()).channels.map((c) => c.path).sort()).toEqual(['channels/notes', 'general', 'ops'])
    // Its thread reads under the new path, and says it: this handle knew the channel by its old one.
    expect((await team.threads({ channel: 'channels/notes' })).threads.map((t) => [t.message.id, t.message.channel])).toEqual([[root.id, 'channels/notes']])
    expect((await team.thread(root.id)).message.channel).toBe('channels/notes')
    expect((await team.threads({ channel: 'ada/notes' })).threads).toEqual([])
    // The old path is free: a post there makes a new channel.
    const fresh = await team.post('ada/notes', { text: 'in a new channel' })
    expect(fresh.channel).toBe('ada/notes')
    expect((await team.threads({ channel: 'channels/notes' })).threads.map((t) => t.message.id)).toEqual([root.id])

    await expect(team.renameChannel('nowhere', 'somewhere')).rejects.toMatchObject({ status: 404, code: 'channel_not_found' })
    await expect(team.renameChannel('channels/notes', 'ops')).rejects.toMatchObject({ status: 409, code: 'channel_exists', message: 'ops is a channel already' })
    await expect(team.renameChannel('ops', 'ops')).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    await expect(team.renameChannel('ops', 'Not A Path')).rejects.toMatchObject({ status: 400 })
    // A project's own code manages nothing on Vercel's board: the API refuses it.
    await expect(handleOn(api, 'project:prj_pong:production').renameChannel('ops', 'ops/all')).rejects.toMatchObject({ status: 403 })
    expect((await team.channels()).channels.map((c) => c.path).sort()).toEqual(['ada/notes', 'channels/notes', 'general', 'ops'])
  })

  it('forgets a channel under its old path once it reads it renamed by another handle', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const root = await team.post('ada/notes', { text: 'the plan' })
    expect((await team.threads({ channel: 'ada/notes' })).threads.map((t) => t.message.id)).toEqual([root.id])
    await handleOn(api, 'user:u_ada').renameChannel('ada/notes', 'channels/notes')
    // It knew `ada/notes` by its ID: the thread says where it is now, and the old path names nothing here any more.
    expect((await team.thread(root.id)).message.channel).toBe('channels/notes')
    const fresh = await team.post('ada/notes', { text: 'in a new channel' })
    expect(fresh.channel).toBe('ada/notes')
    expect((await team.threads({ channel: 'channels/notes' })).threads.map((t) => t.message.id)).toEqual([root.id])
    expect((await team.threads({ channel: 'ada/notes' })).threads.map((t) => t.message.id)).toEqual([fresh.id])
  })

  it("shows a channel's threads from the thread list alone where the API lists them with their messages, and reads each by ID where it doesn't, asking it once", async () => {
    const shown = async (inlineThreadMessages: boolean) => {
      // It names actors with its reads either way, so the first list isn't also the read that learns it doesn't.
      const api = fakeMessageboard({ inlineThreadMessages, inlineActors: true })
      const team = handleOn(api)
      const roots = []
      for (let i = 0; i < 20; i++) roots.push(await team.post('busy', { text: `thread ${i}` }))
      for (const root of roots.slice(0, 10)) await team.reply(root.id, { text: `reply to ${root.text}` })
      const count = async () => {
        api.requests.length = 0
        const { threads } = await team.threads({ channel: 'busy' })
        return { threads, listed: api.requests.filter((r) => /\/threads$/.test(r)).length, byId: api.requests.filter((r) => /\/messages\/msg_/.test(r)).length }
      }
      const first = await count()
      // An edit since the first listing: the next one shows the root as it is now.
      await team.edit(roots[0]!.id, 'thread 0, edited')
      return { first, again: await count() }
    }
    const inline = await shown(true)
    const today = await shown(false)
    // The same summaries either way: a root for each, and a latest reply for the ten with one.
    const summaries = (threads: { message: { text: string }; last: { text: string } | null }[]) => threads.map((t) => [t.message.text, t.last?.text ?? null])
    expect(summaries(inline.first.threads)).toEqual(summaries(today.first.threads))
    expect(inline.first.threads.filter((t) => t.last)).toHaveLength(10)
    // With them, the list is the only request, and an edit since shows: they come as they are now.
    expect(inline.first).toMatchObject({ listed: 1, byId: 0 })
    expect(inline.again).toMatchObject({ listed: 1, byId: 0 })
    expect(summaries(inline.again.threads)).toContainEqual(['thread 0, edited', 'reply to thread 0'])
    expect(summaries(inline.again.threads)).toEqual(summaries(today.again.threads))
    // Vercel's API today refuses the parameter: the list is read again without it, each message by ID as before,
    expect(today.first).toMatchObject({ listed: 2, byId: 30 })
    // and it isn't asked again.
    expect(today.again).toMatchObject({ listed: 1, byId: 30 })
  })

  it('finds who a message mentions from its text, in the feed: you by your handle or ID, and anyone else by name, alone or with a trailing / what is under it', async () => {
    const api = fakeMessageboard()
    const julian = handleOn(api)
    const val = handleOn(api, 'user:u_val')
    const claude = julian.as('claude')
    const me = await claude.me()
    const mine = await julian.me()
    const { cursor: start } = await val.channel('dev').messages()
    await val.post('dev', { text: `@${me.handle}: can you look?` })
    await val.post('dev', { text: `cc @[${me.actor}]` })
    await val.post('dev', { text: `@${mine.handle} and nobody else` })
    await val.post('dev', { text: 'no one is named here, and `@' + me.handle + '` in code is not a mention' })
    const texts = async (as: typeof julian, mentions: string) =>
      (await as.poll({ channel: 'dev', mentions, after: start })).events.map((event) => event.message!.text.slice(0, 12)).sort()
    // The agent is found by its own handle and by its ID, and not where only its person is named.
    expect(await texts(claude, 'me')).toEqual([`@${me.handle}`.slice(0, 12), 'cc @[vercel:'].sort())
    // The person's name finds them alone, and with a trailing `/` their agents' too, as on any board.
    expect(await texts(val, mine.handle)).toEqual(['@julian and '])
    expect(await texts(val, `${mine.handle}/`)).toEqual(['@julian and ', '@julian/clau'])
    // A wait for a mention of you wakes on one.
    const waiting = claude.poll({ channel: 'dev', mentions: 'me', wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await val.post('dev', { text: 'not this one' })
    await val.post('dev', { text: `@${me.handle} this one` })
    expect((await waiting).events.map((event) => event.message?.text)).toEqual([`@${me.handle} this one`])
  }, 15_000)

  it('finds a mention board() settled to an actor ID by the handle it was written as, in the feed, from the actors list once a process', async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
    const julian = handleOn(api)
    // Two actors who wrote somewhere else, so nothing a read of dev answers names them.
    await julian.as('claude').post('other', { text: 'hi' })
    await handleOn(api, 'user:u_ada').post('other', { text: 'hi' })
    // And a project's agent, whom the API names under the project (`pong/claude`).
    await pongBoard(api).as('claude').post('other', { text: 'hi' })
    const val = handleOn(api, 'user:u_val')
    const { cursor: start } = await val.channel('dev').messages()
    const asking = await val.post('dev', { text: '@julian/claude can you look?' })
    await val.post('dev', { text: 'and @ada, can you?' })
    await val.post('dev', { text: '@nobody-here, anyone?' })
    await val.post('dev', { text: '@[vercel:user:u_zed+claude] are you there?' })
    const pinging = await val.post('dev', { text: '@pong/claude ping' })
    // What's stored is the ID each handle settled to.
    expect(asking.text).toBe('@[vercel:user:u_jb+claude] can you look?')
    expect(pinging.text).toBe('@[vercel:project:prj_pong:production+claude] ping')
    const inner = as(api, 'user:u_val')
    const asked: string[][] = []
    const lists: number[] = []
    let failing = false
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/actors')) (url.searchParams.has('id') ? asked.push(url.searchParams.getAll('id').sort()) : lists.push(1))
      if (failing && url.pathname.endsWith('/actors')) return Response.json({ error: { code: 'internal_error', message: 'Something went wrong.' } }, { status: 500 })
      return inner(input, init)
    }) as typeof globalThis.fetch
    /** The messages the feed has that mention someone, read in a process of its own, as each `vb wait --mentions` is. */
    const mentioning = async (mentions: string, channel: string | undefined = 'dev') =>
      (await board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).poll({ ...(channel ? { channel } : {}), mentions, after: start })).events.map((event) => event.message?.text)
    const fresh = () => board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
    // By the handle as written, by the person it's under with a trailing `/`, and by its ID: the same message.
    expect(await mentioning('julian/claude')).toEqual([asking.text])
    // No mentioned actor is asked for by ID.
    expect(asked.flat().filter((id) => ['vercel:project:prj_pong:production+claude', 'vercel:user:u_ada', 'vercel:user:u_jb+claude', 'vercel:user:u_zed+claude'].includes(id))).toEqual([])
    expect(await mentioning('julian/')).toEqual([asking.text])
    expect(await mentioning('julian')).toEqual([])
    expect(await mentioning('vercel:user:u_jb+claude')).toEqual([asking.text])
    expect(await mentioning('ada', undefined)).toEqual(['and @[vercel:user:u_ada], can you?'])
    // A handle that settled to no one is still matched as written.
    expect(await mentioning('nobody-here')).toEqual(['@nobody-here, anyone?'])
    // A project's agent by the API's handle for it, and by its project with a trailing `/`; neither it nor an ID the API names no one by is a bare `claude`.
    expect(await mentioning('pong/claude')).toEqual([pinging.text])
    expect(await mentioning('pong/')).toEqual([pinging.text])
    expect(await mentioning('pong')).toEqual([])
    expect(await mentioning('claude')).toEqual([])
    // An ID asks for that actor alone, for the handle it goes by.
    asked.length = 0
    expect(await mentioning('vercel:user:u_jb+claude')).toEqual([asking.text])
    expect(asked.flat()).toContain('vercel:user:u_jb+claude')
    // A wait for a mention wakes on one settled to an ID.
    const waiting = fresh().poll({ channel: 'dev', mentions: 'julian/claude', wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await val.post('dev', { text: '@ada not this one' })
    await val.post('dev', { text: '@julian/claude this one' })
    expect((await waiting).events.map((event) => event.message?.text)).toEqual(['@[vercel:user:u_jb+claude] this one'])
    // A name reads the actors list once a process: each poll above is a process of its own, and an ID reads none.
    expect(lists).toHaveLength(10)
    const one = fresh()
    await one.poll({ channel: 'dev', mentions: 'julian', after: start })
    const read = lists.length
    await one.poll({ channel: 'dev', mentions: 'julian', after: start })
    expect(lists.length).toBe(read)
    // A read of the actors that fails fails the poll, which reads the same change again and finds the mention.
    const { cursor } = await fresh().poll({ channel: 'dev' })
    await val.post('dev', { text: '@pong/claude again' })
    const later = fresh()
    failing = true
    await expect(later.poll({ channel: 'dev', mentions: 'pong/', after: cursor })).rejects.toMatchObject({ status: 500 })
    failing = false
    expect((await later.poll({ channel: 'dev', mentions: 'pong/', after: cursor })).events.map((event) => event.message?.text)).toEqual(['@[vercel:project:prj_pong:production+claude] again'])
  }, 15_000)

  it('refuses to find threads by who wrote them or where they came from, without a request', async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true })
    const team = handleOn(api)
    const ids = (page: { threads: { message: { id: string } }[] }) => page.threads.map((thread) => thread.message.id)
    const root = await team.post('archive', { text: 'osprey nests here' })
    await team.reply(root.id, { text: 'osprey, seen today' })
    await team.label(root.id, { set: { kind: 'sighting' } })
    await team.threads({ channel: 'archive', limit: 1 })
    api.requests.length = 0
    // The API keeps no index for either: answering would read every thread of the channel, a request each.
    for (const [filter, named] of [[{ by: 'julian' }, 'author'], [{ from: 'slack' }, 'source']] as const) {
      await expect(team.threads({ channel: 'archive', ...filter }), named).rejects.toMatchObject({
        status: 501,
        code: 'not_supported',
        message: `Vercel's boards don't support reading threads by ${named} yet: their search finds these only with text of 3 characters or more. Read one channel's threads, or one thread, and look through what it answers`,
      })
    }
    // Text the search takes, but not with more than 5 labels.
    const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`k${n}`, 'v']))
    await expect(team.threads({ channel: 'archive', label: six, text: 'osprey' })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('more than 5 labels yet') })
    expect(api.requests).toEqual([])
    // The rest of text with them, the search answers.
    const found = async (query: Parameters<typeof team.threads>[0]) => (await team.threads({ text: 'osprey', ...query })).threads.map((thread) => thread.message.id)
    expect(await found({ channel: 'archive', by: 'julian' })).toEqual([root.id])
    expect(await found({ re: root.id })).toEqual([root.id])
    expect(await found({ channel: 'archive', label: { kind: 'sighting', step: 'fix' } })).toEqual([])
    expect(await found({ channel: 'archive', label: { kind: 'sighting' } })).toEqual([root.id])
    expect(await found({ channel: 'archive/' })).toEqual([root.id])
    // In one thread, it's read whole, and matched by any filter.
    for (const filter of [{ by: 'julian' }, { from: 'board' }]) expect(ids(await team.threads({ re: root.id, ...filter })), JSON.stringify(filter)).toEqual([root.id])
    // Mentions are the search's too: in a tree, with a label, and after a cursor.
    for (const filter of [{ channel: 'archive/' }, { channel: 'archive', label: { kind: 'sighting' } }, { re: root.id }])
      expect(ids(await team.threads({ mentions: 'me', ...filter })), JSON.stringify(filter)).toEqual([])
    api.requests.length = 0
    // What it does index still narrows a read: a root's label, in one request for the list.
    expect((await team.threads({ channel: 'archive', label: { kind: 'sighting' } })).threads.map((thread) => thread.message.id)).toEqual([root.id])
    expect(api.requests.filter((request) => /\/threads\/[^/]+\/messages$/.test(request))).toEqual([])
  })

  it("finds threads by mention or text in one page of a channel's threads, by each one's first and newest message, in the requests a plain read sends and one more", async () => {
    // A team without search, which looks through the page.
    const api = fakeMessageboard({ search: false, inlineThreadMessages: true, inlineActors: true })
    const julian = handleOn(api)
    const val = handleOn(api, 'user:u_val')
    // A question to julian's agent as a thread of its own, one as the newest reply, and one a later reply buried.
    const asked = await val.post('dev', { text: '@julian/claude what is the cache key?' })
    const replied = await val.post('dev', { text: 'deploy failed' })
    await val.reply(replied.id, { text: '@julian/claude can you look?' })
    const buried = await val.post('dev', { text: 'flaky test' })
    await val.reply(buried.id, { text: '@julian/claude seen this?' })
    await val.reply(buried.id, { text: 'never mind' })
    for (let n = 0; n < 3; n++) await val.post('dev', { text: `noise ${n}` })
    // Readers of one backend, which asked the search once and was answered 404.
    const team = handleOn(api)
    await team.threads({ channel: 'dev', mentions: 'me' })
    const claude = () => team.as('claude')
    const ids = (page: { threads: { message: { id: string } }[] }) => page.threads.map((thread) => thread.message.id)
    // A plain read of the channel, for what it costs.
    let reader = claude()
    api.requests.length = 0
    await reader.threads({ channel: 'dev' })
    const plain = api.requests.length
    reader = claude()
    api.requests.length = 0
    const mine = await reader.threads({ channel: 'dev', mentions: 'me' })
    // The thread that asks, and the one whose newest reply does; the buried mention isn't on either end.
    expect(ids(mine)).toEqual([asked.id, replied.id])
    expect(mine.scanned).toBe(6)
    expect(mine.older).toBeNull()
    // One more than a plain read: who `me` is. No thread is read for it.
    expect(api.requests.length).toBe(plain + 1)
    expect(api.requests.filter((request) => /\/threads\/[^/]+\/messages|\/messages\//.test(request))).toEqual([])
    // By handle: who goes by it is read from the actors list, in one request at most.
    reader = claude()
    api.requests.length = 0
    expect(ids(await reader.threads({ channel: 'dev', mentions: 'julian/claude' }))).toEqual([asked.id, replied.id])
    expect(api.requests.length).toBeLessThanOrEqual(plain + 1)
    // A page at a time: each says how many it looked through, and its `older` pages back the same way.
    const newest = await julian.threads({ channel: 'dev', mentions: 'julian/claude', limit: 4 })
    expect([ids(newest), newest.scanned]).toEqual([[], 4])
    const back = await julian.threads({ channel: 'dev', mentions: 'julian/claude', limit: 4, before: newest.older! })
    expect([ids(back), back.scanned, back.older]).toEqual([[asked.id, replied.id], 2, null])
  })

  it('reads each thread of the page for its first and newest message once, on an API that lists threads without them', async () => {
    const api = fakeMessageboard({ search: false })
    const val = handleOn(api, 'user:u_val')
    const asked = await val.post('dev', { text: '@julian/claude what is the cache key?' })
    const replied = await val.post('dev', { text: 'deploy failed' })
    await val.reply(replied.id, { text: '@julian/claude can you look?' })
    await val.post('dev', { text: 'noise' })
    const byRef = () => api.requests.filter((request) => /^GET .*\/messages\/[^/]+$/.test(request)).length
    const reader = handleOn(api).as('claude')
    await reader.threads({ channel: 'dev' })
    api.requests.length = 0
    await reader.threads({ channel: 'dev' })
    const plain = byRef()
    api.requests.length = 0
    expect((await reader.threads({ channel: 'dev', mentions: 'me' })).threads.map((thread) => thread.message.id)).toEqual([asked.id, replied.id])
    // The ends it matched on are the ones its summaries show: no thread is read for them twice.
    expect(byRef()).toBe(plain)
  })

  describe('a read by text', () => {
    const ids = (page: { threads: { message: { id: string } }[] }) => page.threads.map((thread) => thread.message.id)
    const searches = (api: ReturnType<typeof fakeMessageboard>) => api.requests.filter((request) => /^POST .*\/search$/.test(request)).length
    /** A thread whose text matches only under a newer reply, so neither of its ends says it, and one that says it at its root. */
    async function seed(team: ReturnType<typeof handleOn>) {
      const literal = await team.post('dev', { text: 'Deploy FAILED at 100% on a_b' })
      const lookalike = await team.post('dev', { text: 'deploy failed at 1000 on axb' })
      await team.reply(lookalike.id, { text: 'a reply that says Crème Brûlée' })
      await team.reply(lookalike.id, { text: 'never mind' })
      await team.post('dev', { text: 'nothing to see' })
      await team.post('ops', { text: 'deploy failed in ops' })
      return { literal, lookalike }
    }

    it("finds a thread by any of its messages, in any case and as written, as it reads now, and with a label, by the API's search", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const { literal, lookalike } = await seed(team)
      api.requests.length = 0
      const found = async (text: string, label?: Record<string, string>) => {
        const page = await team.threads({ channel: 'dev', text, ...(label ? { label } : {}) })
        // A search says nothing of how far it looked: it looked at every message.
        expect(page.scanned, text).toBeUndefined()
        return ids(page)
      }
      // The latest active last, as a page lists them.
      expect(await found('DEPLOY failed')).toEqual([literal.id, lookalike.id])
      expect(await found('100%')).toEqual([literal.id])
      expect(await found('a_b')).toEqual([literal.id])
      expect(await found('crème BRÛLÉE')).toEqual([lookalike.id])
      await team.edit(lookalike.id, 'deploy fixed')
      expect(await found('1000')).toEqual([])
      expect(await found('DEPLOY FIXED')).toEqual([lookalike.id])
      // A label on the message, or on its thread's root for a reply.
      await team.label(literal.id, { set: { kind: 'bug' } })
      await team.reply(literal.id, { text: 'deploy retried' })
      expect(await found('deploy', { kind: 'bug' })).toEqual([literal.id])
      expect(await found('retried', { kind: 'bug' })).toEqual([literal.id])
      expect(await found('deploy', { kind: 'feature' })).toEqual([])
      // Each by the search, and no read of the channel's thread list.
      expect(searches(api)).toBe(9)
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toEqual([])
    })

    it('finds text in every channel the caller reads when it names none, each thread with its channel', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const { literal, lookalike } = await seed(team)
      const ops = (await team.threads({ channel: 'ops' })).threads[0]!.message
      const page = await team.threads({ text: 'deploy FAILED' })
      expect(page.threads.map((thread) => [thread.message.id, thread.message.channel])).toEqual([
        [literal.id, 'dev'],
        [lookalike.id, 'dev'],
        [ops.id, 'ops'],
      ])
      expect(page.older).toBeNull()
      // A caller held to one channel finds nothing in the others.
      const fixer = team.as('fixer', { can: { ops: ['read'] } })
      expect(ids(await fixer.threads({ text: 'deploy FAILED' }))).toEqual([ops.id])
    })

    it("pages back through a search's threads by their older, each thread once", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const made: string[] = []
      for (let n = 0; n < 5; n++) made.push((await team.post('dev', { text: `build ${n} failed` })).id)
      // The newest thread matches twice in a row: it's listed once, and the page still holds two threads.
      await team.reply(made[4]!, { text: 'build failed again' })
      await team.post('dev', { text: 'unrelated' })
      const seen: string[] = []
      let page = await team.threads({ channel: 'dev', text: 'failed', limit: 2 })
      expect(ids(page)).toEqual([made[3], made[4]])
      seen.unshift(...ids(page))
      for (let n = 0; n < 5 && page.older; n++) {
        page = await team.threads({ channel: 'dev', text: 'failed', limit: 2, before: page.older })
        seen.unshift(...ids(page))
      }
      expect(seen).toEqual(made)
      expect(page.older).toBeNull()
    })

    it("refuses a search's older for another search, or for a read with no text", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      for (let n = 0; n < 3; n++) await team.post('dev', { text: `build ${n} failed` })
      await team.post('ops', { text: 'build failed' })
      const { older } = await team.threads({ channel: 'dev', text: 'build', limit: 1 })
      expect(older).toEqual(expect.any(String))
      for (const query of [{ channel: 'dev', text: 'failed' }, { channel: 'ops', text: 'build' }, { text: 'build' }, { channel: 'dev', text: 'build', label: { kind: 'bug' } }, { channel: 'dev' }, { channel: 'dev', text: 'bu' }])
        await expect(team.threads({ ...query, limit: 1, before: older! }), JSON.stringify(query)).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
      // As it came, it reads on.
      expect((await team.threads({ channel: 'dev', text: 'build', limit: 1, before: older! })).threads).toHaveLength(1)
    })

    it('asks the search again when it answers 503, as any read', async () => {
      const api = fakeMessageboard()
      const plain = as(api, 'user:u_jb')
      let unavailable = 1
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const path = new URL(String(input instanceof Request ? input.url : input)).pathname
        if (path.endsWith('/search') && unavailable-- > 0) return Response.json({ error: { code: 'search_unavailable', message: 'Search is unavailable.' } }, { status: 503 })
        return plain(input, init)
      }
      const team = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
      const root = await team.post('dev', { text: 'cache key changed' })
      expect(ids(await team.threads({ channel: 'dev', text: 'cache key' }))).toEqual([root.id])
      expect(unavailable).toBe(-1)
    })

    /** A handle whose requests to the search go through `search`, which answers in place of the API or hands one on (`answer`). */
    const searchedThrough = (api: ReturnType<typeof fakeMessageboard>, search: (answer: () => Promise<Response>) => Response | Promise<Response>) => {
      const plain = as(api, 'user:u_jb')
      const fetch: typeof globalThis.fetch = async (input, init) =>
        new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/search') ? search(() => plain(input, init)) : plain(input, init)
      return board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    }

    it("turns the search off only for its own route's 404, and answers a board or channel the API doesn't have as any read does", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const root = await team.post('dev', { text: 'checkout is slow' })
      await team.reply(root.id, { text: 'a cache miss here' })
      await team.reply(root.id, { text: 'fixed' })
      // The channel's feed answers 404 once, before the search is asked.
      let missing = 1
      const plain = as(api, 'user:u_jb')
      const fetch: typeof globalThis.fetch = async (input, init) =>
        new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/changes') && missing-- > 0
          ? Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 })
          : plain(input, init)
      const flaky = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
      await expect(flaky.threads({ channel: 'dev', text: 'cache miss' })).rejects.toMatchObject({ status: 404 })
      // The next read still searches: the match under a newer reply is found, and no page is looked through.
      const page = await flaky.threads({ channel: 'dev', text: 'cache miss' })
      expect([ids(page), page.scanned]).toEqual([[root.id], undefined])
      // A board the API doesn't have is its 404 on a whole board's search, as on a channel's read.
      const nowhere = board({ backend: vercel({ team: 'team_test', board: 'brd_missing', api: API, fetch: plain, files: api.files }) })
      await expect(nowhere.threads({ channel: 'dev' })).rejects.toMatchObject({ status: 404, code: 'board_not_found' })
      await expect(nowhere.threads({ text: 'cache miss' })).rejects.toMatchObject({ status: 404, code: 'board_not_found' })
    })

    it("answers a search result without its thread's first and newest messages as a malformed answer, and reads nothing more for it", async () => {
      const api = fakeMessageboard()
      const team = searchedThrough(api, async (answer) => {
        const page = (await (await answer()).json()) as { results: { message: unknown; thread: Record<string, unknown> }[]; cursor: string | null }
        return Response.json({ ...page, results: page.results.map(({ message, thread: { rootMessage: _root, latestMessage: _latest, ...thread } }) => ({ message, thread })) })
      })
      const root = await team.post('dev', { text: 'cache key changed' })
      await team.reply(root.id, { text: 'cache key reverted' })
      api.requests.length = 0
      await expect(team.threads({ channel: 'dev', text: 'cache key' })).rejects.toMatchObject({ status: 502, code: 'remote_error' })
      expect(api.requests.filter((request) => /^GET .*\/messages(\/|$)/.test(request))).toEqual([])
    })

    it("reads a search's older as a search before anything else, and refuses it as invalid_cursor where none goes on from it", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      for (let n = 0; n < 3; n++) await team.post('dev', { text: `build ${n} failed` })
      await team.post('ops', { text: 'ops is quiet' })
      const { older } = await team.threads({ channel: 'dev', text: 'build', limit: 1 })
      expect(older).toEqual(expect.any(String))
      const refusal = (who: typeof team, query: Parameters<typeof team.threads>[0]) => who.threads({ ...query, limit: 1, before: older! }).catch((error: unknown) => error)
      // A channel that isn't there, and one the caller can't read, answer the same.
      const missing = await refusal(team, { channel: 'nope', text: 'build' })
      const unreadable = await refusal(team.as('ops', { can: { ops: ['read'] } }), { channel: 'dev', text: 'build' })
      expect(missing).toMatchObject({ status: 400, code: 'invalid_cursor' })
      expect((unreadable as Error).message).toBe((missing as Error).message)
      // Nor does it go on as a read the search doesn't answer.
      for (const query of [{ channel: 'dev', text: 'build', label: { kind: 'bug', area: 'ci' } }, { text: 'build', label: { kind: 'bug', area: 'ci' } }, {}, { channel: 'dev', mentions: 'me' }])
        expect(await refusal(team, query), JSON.stringify(query)).toMatchObject({ status: 400, code: 'invalid_cursor' })
    })

    it('answers a page of a search by text and a label that holds nothing with an older that reads on to the match after it', async () => {
      const api = fakeMessageboard()
      const answered: { results: unknown[]; cursor: string | null }[] = []
      const team = searchedThrough(api, async (answer) => {
        const response = await answer()
        answered.push(await response.clone().json())
        return response
      })
      const bug = await team.post('dev', { text: 'flaky test' })
      await team.label(bug.id, { set: { kind: 'bug' } })
      // Newer than it, more of the text without the label than the search reads past for a page of one.
      for (let n = 0; n < 25; n++) await team.post('dev', { text: `flaky test ${n}` })
      const page = await team.threads({ channel: 'dev', text: 'flaky', label: { kind: 'bug' }, limit: 1 })
      expect([ids(page), page.older]).toEqual([[], expect.any(String)])
      const next = await team.threads({ channel: 'dev', text: 'flaky', label: { kind: 'bug' }, limit: 1, before: page.older! })
      expect([ids(next), next.older]).toEqual([[bug.id], null])
      // A request each.
      expect(answered.map(({ results, cursor }) => [results.length, cursor !== null])).toEqual([
        [0, true],
        [1, false],
      ])
      // A reply finds its thread by its root's label while the root is there, and not once it's deleted.
      await team.reply(bug.id, { text: 'still flaky' })
      expect(ids(await team.threads({ channel: 'dev', text: 'still flaky', label: { kind: 'bug' } }))).toEqual([bug.id])
      await team.delete(bug.id)
      expect(ids(await team.threads({ channel: 'dev', text: 'still flaky', label: { kind: 'bug' } }))).toEqual([])
    })

    /** A slack import by project prj_pong into `channel`, saying `text`: its thread's root. */
    async function imported(api: ReturnType<typeof fakeMessageboard>, channel: string, text: string) {
      const pong = handleOn(api, 'project:prj_pong:production')
      await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
      const author = { id: 'slack:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
      const { message } = await pong.syncImport({ op: 'post', author, from: 'slack', channel, text, origin: { thread: `slack:C1:${text.length}`, subthread: null, message: String(text.length), context: null } })
      return message!
    }

    it("finds text by an author, a source, in one thread, under a subtree, and with several labels, by the API's search", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const { literal, lookalike } = await seed(team)
      const web = await team.post('dev/web', { text: 'deploy failed on web' })
      const hers = await handleOn(api, 'user:u_ada').post('dev', { text: 'deploy failed for ada' })
      const slack = await imported(api, 'dev', 'deploy failed on slack')
      await team.label(literal.id, { set: { kind: 'bug', team: 'b' } })
      await team.label(hers.id, { set: { kind: 'bug' } })
      api.requests.length = 0
      const found = async (query: Parameters<typeof team.threads>[0]) => ids(await team.threads({ text: 'deploy', ...query }))
      expect(await found({ channel: 'dev', by: 'me' })).toEqual([literal.id, lookalike.id])
      expect(await found({ channel: 'dev', by: 'ada' })).toEqual([hers.id])
      expect(await found({ channel: 'dev', from: 'board' })).toEqual([literal.id, lookalike.id, hers.id])
      expect(await found({ channel: 'dev', from: 'pong/slack' })).toEqual([slack])
      // In one thread, by a reply's text.
      expect(await found({ re: lookalike.id, text: 'crème' })).toEqual([lookalike.id])
      expect(await found({ re: literal.id, text: 'crème' })).toEqual([])
      // A subtree is the channel and every channel under it.
      expect(await found({ channel: 'dev/' })).toEqual([literal.id, lookalike.id, web.id, hers.id, slack])
      // Every label must match, one of a label's values.
      expect(await found({ channel: 'dev', label: { kind: 'bug', team: 'a|b' } })).toEqual([literal.id])
      expect(await found({ channel: 'dev', label: { kind: 'bug', team: 'a' } })).toEqual([])
      // Each by the search, and no read of a thread list.
      expect(searches(api)).toBe(9)
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toEqual([])
    })

    it("lists each thread once across a search's pages, by its newest match", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const a = await team.post('dev', { text: 'build A failed' })
      const b = await team.post('dev', { text: 'build B failed' })
      const c = await team.post('dev', { text: 'build C failed' })
      await team.reply(a.id, { text: 'failed again' })
      const seen: string[] = []
      api.requests.length = 0
      let page = await team.threads({ channel: 'dev', text: 'failed', limit: 1 })
      seen.push(...ids(page))
      for (let n = 0; n < 5 && page.older; n++) {
        page = await team.threads({ channel: 'dev', text: 'failed', limit: 1, before: page.older })
        seen.push(...ids(page))
      }
      expect(seen).toEqual([a.id, c.id, b.id])
      expect(page.older).toBeNull()
      // One request to the search a page.
      expect(searches(api)).toBe(3)
    })

    it("sends who wrote it and where it came from as the API's search names them", async () => {
      const api = fakeMessageboard()
      const bodies: Record<string, unknown>[] = []
      const sending = (principal: string) => {
        const plain = as(api, principal)
        const fetch: typeof globalThis.fetch = async (input, init) => {
          if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/search')) bodies.push(JSON.parse(String(init?.body)))
          return plain(input, init)
        }
        return board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
      }
      const team = sending('user:u_jb')
      const pong = sending('project:prj_pong:production')
      const mine = await team.post('dev', { text: 'deploy from julian' })
      const claude = await team.as('claude').post('dev', { text: 'deploy from claude' })
      const hers = await handleOn(api, 'user:u_ada').post('dev', { text: 'deploy from ada' })
      const slack = await imported(api, 'dev', 'deploy on slack')
      const sent = async (who: typeof team, query: Parameters<typeof team.threads>[0]) => {
        bodies.length = 0
        const page = await who.threads({ channel: 'dev', text: 'deploy', ...query })
        expect(bodies, JSON.stringify(query)).toHaveLength(1)
        return [ids(page), bodies[0]]
      }
      expect(await sent(team, { by: 'me' })).toEqual([[mine.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb'] } })])
      expect(await sent(team.as('claude'), { by: 'me' })).toEqual([[claude.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb+claude'] } })])
      // A person's handle names them as an actor, alone. With a trailing `/`, as a principal too: them, and their agents.
      expect(await sent(team, { by: 'julian' })).toEqual([[mine.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb'] } })])
      expect(await sent(team, { by: 'julian/' })).toEqual([[mine.id, claude.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb'], principals: ['vercel:user:u_jb'] } })])
      expect(await sent(team, { by: 'ada' })).toEqual([[hers.id], expect.objectContaining({ by: { actors: ['vercel:user:u_ada'] } })])
      // A bare key is the caller's own project's, or an import that names none; another project's by its name.
      expect(await sent(pong, { from: 'slack' })).toEqual([[slack], expect.objectContaining({ sources: ['/slack', 'prj_pong/slack'] })])
      expect(await sent(team, { from: 'slack' })).toEqual([[], expect.objectContaining({ sources: ['/slack'] })])
      expect(await sent(team, { from: 'pong/slack' })).toEqual([[slack], expect.objectContaining({ sources: ['prj_pong/slack'] })])
      expect(await sent(team, { from: 'board' })).toEqual([[mine.id, claude.id, hers.id], expect.objectContaining({ sources: ['board'] })])
      // Someone no one goes by is the value as written, which no actor's ID is.
      expect(await sent(team, { by: 'nobody' })).toEqual([[], expect.objectContaining({ by: { actors: ['nobody'] } })])
      // An agent's handle names it alone. With a trailing `/`, as one to look under too: it, and the profiles under it.
      const session = await team.as('claude/812').post('dev', { text: 'deploy from a session of claude' })
      await team.as('claudette').post('dev', { text: 'deploy from claudette' })
      for (const agent of ['julian/claude', 'vercel:user:u_jb+claude']) {
        expect(await sent(team, { by: agent })).toEqual([[claude.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb+claude'] } })])
        expect(await sent(team, { by: `${agent}/` })).toEqual([[claude.id, session.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb+claude'], under: ['vercel:user:u_jb+claude'] } })])
      }
      expect(await sent(team, { by: 'julian/claude/812' })).toEqual([[session.id], expect.objectContaining({ by: { actors: ['vercel:user:u_jb+claude/812'] } })])
    })

    it("finds a person's agents by their handle with a trailing / when only their agents have written, through their principal", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const fixed = await handleOn(api, 'user:u_ada').as('fixer').post('dev', { text: 'deploy fixed by the fixer' })
      await team.post('dev', { text: 'deploy failed' })
      expect(ids(await team.threads({ channel: 'dev', text: 'deploy', by: 'ada/' }))).toEqual([fixed.id])
      // She wrote nothing herself.
      expect(ids(await team.threads({ channel: 'dev', text: 'deploy', by: 'ada' }))).toEqual([])
    })

    it("sends a project's ID in --source as it is, and refuses a project name it can't find, offering the ID", async () => {
      const api = fakeMessageboard({ namesNarrowed: false })
      const slack = await imported(api, 'dev', 'deploy on slack')
      const reads: string[] = []
      const plain = as(api, 'user:u_jb')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        reads.push(`${init?.method ?? 'GET'} ${new URL(String(input instanceof Request ? input.url : input)).pathname}`)
        return plain(input, init)
      }
      const fresh = () => board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
      // An ID is no name: it costs the read what one without it does, and no read of the names more.
      expect(ids(await fresh().threads({ channel: 'dev', text: 'deploy' }))).toEqual([slack])
      const plainRead = reads.splice(0)
      const team = fresh()
      expect(ids(await team.threads({ channel: 'dev', text: 'deploy', from: 'prj_pong/slack' }))).toEqual([slack])
      expect(reads).toEqual(plainRead)
      // A caller the API names nobody to can't find a project by its name: it's told to pass the ID.
      const narrowed = team.as('reader', { can: { dev: ['read'] } })
      await expect(narrowed.threads({ channel: 'dev', text: 'deploy', from: 'pong/slack' })).rejects.toMatchObject({ status: 400, code: 'invalid_request', message: expect.stringContaining('prj_') })
      await expect(team.threads({ channel: 'dev', text: 'deploy', from: 'nowhere/slack' })).rejects.toMatchObject({ status: 400, code: 'invalid_request', message: expect.stringContaining('prj_') })
      expect(ids(await narrowed.threads({ channel: 'dev', text: 'deploy', from: 'prj_pong/slack' }))).toEqual([slack])
    })

    it("refuses text with a label of an empty value, which Vercel's API keeps none of, without a request", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'build failed', labels: { comment: '' } })
      api.requests.length = 0
      await expect(team.threads({ channel: 'dev', text: 'build', label: { comment: '' } })).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('an empty label value') })
      expect(api.requests).toEqual([])
    })

    it("checks a search's older, and whether the team has search, before it answers for an author no one goes by", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      for (let n = 0; n < 3; n++) await team.post('dev', { text: `build ${n} failed` })
      const { older } = await team.threads({ channel: 'dev', text: 'build', limit: 1 })
      await expect(team.threads({ channel: 'dev', text: 'build', by: 'nobody', limit: 1, before: older! })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
      // A team without search answers the same before the read learns it and after.
      const without = handleOn(fakeMessageboard({ search: false }))
      await without.post('dev', { text: 'build failed' })
      for (const time of ['first', 'second']) await expect(without.threads({ channel: 'dev', text: 'build', by: 'nobody' }), time).rejects.toMatchObject({ status: 501, message: expect.stringContaining('reading threads by author') })
    })

    it("refuses one board's search older on another, whose channels have the same IDs", async () => {
      const api = fakeMessageboard({ boards: [{ name: 'Security', id: 'brd_sec' }] })
      const general = handleOn(api)
      const security = board({ backend: vercel({ team: 'team_test', board: 'brd_sec', api: API, fetch: as(api, 'user:u_jb'), files: api.files }) })
      for (const team of [general, security]) for (let n = 0; n < 3; n++) await team.post('general', { text: `build ${n} failed` })
      const { older } = await general.threads({ channel: 'general', text: 'build', limit: 1 })
      await expect(security.threads({ channel: 'general', text: 'build', limit: 1, before: older! })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
    })

    it('refuses text with more than 5 labels, or a label of more than 10 values, without a request', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'deploy failed' })
      api.requests.length = 0
      const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`k${n}`, 'v']))
      await expect(team.threads({ channel: 'dev', text: 'deploy', label: six })).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('reading threads by text and more than 5 labels') })
      const eleven = Array.from({ length: 11 }, (_, n) => `v${n}`).join('|')
      await expect(team.threads({ channel: 'dev', text: 'deploy', label: { kind: eleven } })).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('reading threads by text and a label of more than 10 values') })
      expect(api.requests).toEqual([])
      // Ten values are a search.
      const ten = Array.from({ length: 10 }, (_, n) => `v${n}`).join('|')
      expect(ids(await team.threads({ channel: 'dev', text: 'deploy', label: { kind: ten } }))).toEqual([])
      expect(searches(api)).toBe(1)
    })

    it("sends labels to the search, which takes no label field: the fake refuses one as Vercel's API does", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'deploy failed' })
      const search = (body: Record<string, unknown>) =>
        as(api, 'user:u_jb')(`${API}/v1/messageboard/boards/brd_test/search?teamId=team_test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const refused = await search({ text: 'deploy', label: 'kind=bug' })
      expect([refused.status, ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([400, 'invalid_request'])
      expect((await search({ text: 'deploy', labels: [{ key: 'kind', values: ['bug'] }] })).status).toBe(200)
    })

    it('matches --text in tail and wait as the search folds it', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const { cursor: after } = await team.channel('dev').messages()
      const posted = await team.post('dev', { text: 'İstanbul ΟΔΟΣ' })
      for (const text of ['istanbul', 'οδοσ']) expect((await team.poll({ channel: 'dev', text, after })).events.map((event) => event.message?.id), text).toEqual([posted.id])
    })

    const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
    const threadOf = (id: string) => `thr_${/^msg_(.+)_\d+$/.exec(id)![1]}`
    const searchBodies = (api: ReturnType<typeof fakeMessageboard>, principal = 'user:u_jb') => {
      const bodies: Record<string, unknown>[] = []
      const plain = as(api, principal)
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/search')) bodies.push(JSON.parse(String(init?.body)))
        return plain(input, init)
      }
      return { bodies, team: board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) }) }
    }
    /** The reads of a message by its ID: what a thread only a read's own filter found is read by, at its root. */
    const rootReads = (api: ReturnType<typeof fakeMessageboard>) => api.requests.filter((request) => /^GET .*\/messages\/msg_[^/]+$/.test(request))
    /** The fake as Vercel's API is now: it lists threads with their messages, and reads the board's feed and a feed's newest events. */
    const feedApi = (options: Parameters<typeof fakeMessageboard>[0] = {}) => fakeMessageboard({ inlineThreadMessages: true, boardFeed: true, feedLast: true, ...options })
    const changesRead = (api: ReturnType<typeof fakeMessageboard>) => api.requests.filter((request) => /^GET .*\/changes$/.test(request)).length

    it('finds threads by text active after a cursor, oldest first, by any message of theirs: one listing and one search', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const { team, bodies } = searchBodies(api)
      await team.post('dev', { text: 'build D failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      await pause()
      const b = await team.post('dev', { text: 'build B failed' })
      await pause()
      await team.reply(a.id, { text: 'unrelated' })
      await pause()
      const e = await team.post('dev', { text: 'nothing' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', text: 'failed', after: a.id }))).toEqual([b.id, a.id])
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toHaveLength(1)
      expect(searches(api)).toBe(1)
      expect(bodies.at(-1)).toMatchObject({ text: 'failed', threadIds: expect.arrayContaining([a, b, e].map(({ id }) => threadOf(id))) })
      expect((bodies.at(-1)!.threadIds as string[]).sort()).toEqual([a, b, e].map(({ id }) => threadOf(id)).sort())
      expect(bodies.at(-1)).not.toHaveProperty('limit')
      expect(ids(await team.threads({ channel: 'dev', text: 'failed', after: a.id, limit: 1 }))).toEqual([b.id])
    })

    it('finds threads by text active after a message under a pattern and in every channel, oldest first, by any message of theirs: one read of the feed and one search', async () => {
      const api = feedApi()
      const { team, bodies } = searchBodies(api)
      const d = await team.post('dev', { text: 'build D failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      await pause()
      const b = await team.post('dev/web', { text: 'build B failed' })
      await pause()
      await team.reply(a.id, { text: 'unrelated' })
      await pause()
      const e = await team.post('ops', { text: 'nothing' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev/', text: 'failed', after: d.id }))).toEqual([b.id, a.id])
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toEqual([])
      // Whether the API reads the board's feed, its newest events, and one page of it.
      expect(changesRead(api)).toBe(3)
      expect(searches(api)).toBe(1)
      expect(bodies.at(-1)).toMatchObject({ text: 'failed', tree: 'dev' })
      expect(bodies.at(-1)).not.toHaveProperty('limit')
      expect((bodies.at(-1)!.threadIds as string[]).sort()).toEqual([a, b].map(({ id }) => threadOf(id)).sort())
      api.requests.length = 0
      expect(ids(await team.threads({ text: 'failed', after: d.id }))).toEqual([b.id, a.id])
      expect(changesRead(api)).toBe(2)
      for (const key of ['tree', 'channel', 'channelId']) expect(bodies.at(-1)).not.toHaveProperty(key)
      expect((bodies.at(-1)!.threadIds as string[]).sort()).toEqual([a, b, e].map(({ id }) => threadOf(id)).sort())
      // Cut at limit by the post each thread is listed at: A's match comes before B's.
      expect(ids(await team.threads({ channel: 'dev/', text: 'failed', after: d.id, limit: 1 }))).toEqual([a.id])
    })

    it('finds threads by a mention after a message in every channel', async () => {
      const api = feedApi()
      const team = handleOn(api)
      const d = await team.post('dev', { text: 'start' })
      await pause()
      const a = await team.post('dev/web', { text: '@julian/claude can you look?' })
      await team.post('ops', { text: 'no one' })
      expect(ids(await team.threads({ mentions: 'julian/', after: d.id }))).toEqual([a.id])
    })

    it("goes on from a read's cursor in a new process, in a channel and in every channel, missing no thread and repeating none, and a wait goes on from it too", async () => {
      for (const scope of [{ channel: 'dev' }, {}]) {
        const api = feedApi()
        // The channel is there before the first read, so that read's cursor names its feed.
        await handleOn(api).post('dev', { text: 'warm up' })
        const first = await handleOn(api).threads({ ...scope, text: 'failed' })
        expect(first.cursor, JSON.stringify(scope)).toMatch('channel' in scope ? /^y1\./ : /^x1\./)
        const team = handleOn(api)
        const made: string[] = []
        for (let n = 0; n < 7; n++) {
          made.push((await team.post('dev', { text: `build ${n} failed` })).id)
          await team.post('dev', { text: `noise ${n}` })
          await pause()
        }
        const collected: string[] = []
        let cursor = first.cursor
        for (let reads = 0; reads < 10; reads++) {
          const page = await handleOn(api).threads({ ...scope, text: 'failed', after: cursor, limit: 3 })
          collected.push(...ids(page))
          cursor = page.cursor
          if (page.threads.length === 0 && !page.more) break
        }
        expect(collected, JSON.stringify(scope)).toEqual(made)
        await team.reply(made[1]!, { text: 'retried' })
        const again = await handleOn(api).threads({ ...scope, text: 'failed', after: cursor })
        expect(ids(again), JSON.stringify(scope)).toEqual([made[1]])
        expect(ids(await handleOn(api).threads({ ...scope, text: 'failed', after: again.cursor })), JSON.stringify(scope)).toEqual([])
        const waited = await handleOn(api).poll({ ...scope, text: 'failed', after: first.cursor })
        expect(waited.events[0]?.message?.id, JSON.stringify(scope)).toBe(made[0])
      }
    }, 30_000)

    it('reads on a part at a time where more came since than a read reads, and says so', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor: start } = await team.threads({ channel: 'dev/', text: 'failed' })
      await pause()
      for (let n = 0; n < 600; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev/web', { text: n + i === 550 ? 'build failed' : `quiet ${n + i}` })))
      const one = (await team.threads({ channel: 'dev/web', limit: 500 })).threads.find((thread) => thread.message.text === 'build failed')!
      api.requests.length = 0
      const p1 = await team.threads({ channel: 'dev/', text: 'failed', after: start })
      expect(p1.threads).toEqual([])
      expect(p1.more).toBe(true)
      expect(changesRead(api)).toBeLessThanOrEqual(12)
      expect(searches(api)).toBeLessThanOrEqual(5)
      const p2 = await team.threads({ channel: 'dev/', text: 'failed', after: p1.cursor })
      expect(ids(p2)).toEqual([one.message.id])
      expect(p2.more).toBeUndefined()
    }, 60_000)

    it('refuses text after a cursor under a pattern where the API reads no feed across channels, and asks its search nothing', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'build failed' })
      api.requests.length = 0
      await expect(team.threads({ channel: 'dev/', text: 'failed', after: '0' })).rejects.toMatchObject({ status: 501 })
      expect(searches(api)).toBe(0)
    })

    it("lists a match the search doesn't have yet under a pattern, for a caller that reads only some channels, once in a loop on cursors", async () => {
      const api = feedApi({ boardFeedNarrowed: true })
      const team = handleOn(api)
      const reader = () => handleOn(api).as('fixer', { can: { 'dev/': ['read'] } })
      await team.post('dev/web', { text: 'warm up' })
      let cursor = (await reader().threads({ channel: 'dev/', text: 'failed' })).cursor
      expect(cursor).toMatch(/^x1\./)
      const made: string[] = []
      const listed: string[] = []
      for (let n = 0; n < 4; n++) {
        const p = await team.post(n % 2 ? 'dev/web' : 'dev/api', { text: `build ${n} failed` })
        made.push(p.id)
        // Posted a moment ago: nothing merges the feed for this caller.
        api.unindexed.add(p.id)
        await team.post('ops', { text: `failed elsewhere ${n}` })
        await team.post('dev/web', { text: `noise ${n}` })
        const page = await reader().threads({ channel: 'dev/', text: 'failed', after: cursor })
        listed.push(...ids(page))
        expect(page.more).toBeUndefined()
        cursor = page.cursor
        // The index catches up.
        api.unindexed.delete(p.id)
      }
      expect(listed).toEqual(made)
      expect(ids(await reader().threads({ channel: 'dev/', text: 'failed', after: cursor }))).toEqual([])
    })

    it("lists a thread once at its newest post where the search answers an older match and the read's filter a new one, and finds a new thread the search doesn't have", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const a = await team.post('dev/web', { text: 'build A failed' })
      const { cursor } = await team.threads({ channel: 'dev/', text: 'failed' })
      await pause()
      const u = await team.post('dev/api', { text: 'build U failed' })
      await pause()
      const again = await team.reply(a.id, { text: 'build failed again' })
      api.unindexed.add(again.id)
      await pause()
      const v = await team.post('dev/web', { text: 'build V failed' })
      api.unindexed.add(v.id)
      api.requests.length = 0
      const page = await team.threads({ channel: 'dev/', text: 'failed', after: cursor })
      expect(ids(page)).toEqual([u.id, a.id, v.id])
      expect(page.threads[1]!.last?.id).toBe(again.id)
      // The thread the search answered isn't read by its root.
      expect(rootReads(api)).toEqual([`GET /boards/General/messages/${v.id}`])
    })

    it('reads at most 50 threads by their roots in a read after a cursor, and goes on from right before the next one', async () => {
      const api = feedApi()
      const team = handleOn(api)
      const { cursor } = await team.threads({ channel: 'dev/', text: 'failed' })
      await pause()
      const made: string[] = []
      for (let n = 0; n < 60; n++) {
        const p = await team.post('dev/web', { text: `build ${n} failed` })
        api.unindexed.add(p.id)
        made.push(p.id)
      }
      api.requests.length = 0
      const p1 = await team.threads({ channel: 'dev/', text: 'failed', after: cursor, limit: 100 })
      expect(ids(p1)).toEqual(made.slice(0, 50))
      expect(p1.more).toBe(true)
      expect(rootReads(api)).toHaveLength(50)
      api.requests.length = 0
      const p2 = await team.threads({ channel: 'dev/', text: 'failed', after: p1.cursor, limit: 100 })
      expect(ids(p2)).toEqual(made.slice(50))
      expect(p2.more).toBeUndefined()
      expect(rootReads(api)).toHaveLength(10)
      expect(ids(await team.threads({ channel: 'dev/', text: 'failed', after: p2.cursor, limit: 100 }))).toEqual([])
    }, 30_000)

    it("lists a thread its own filter found at its match, in the read that finds it, where a cut at limit falls before the thread's newest post, and a wait goes on from the same cursor", async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      api.unindexed.add(a.id)
      await pause()
      const b = await team.post('dev', { text: 'build B failed' })
      await pause()
      const later = await team.reply(a.id, { text: 'unrelated' })
      const p1 = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: cursor, limit: 1 })
      expect(ids(p1)).toEqual([a.id])
      expect(p1.more).toBe(true)
      const p2 = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: p1.cursor, limit: 1 })
      expect(ids(p2)).toEqual([b.id])
      expect(ids(await handleOn(api).threads({ channel: 'dev', text: 'failed', after: p2.cursor, limit: 1 }))).toEqual([])
      expect((await handleOn(api).poll({ channel: 'dev', after: p1.cursor })).events.map((event) => event.message?.id)).toEqual([b.id, later.id])
    })

    it('lists a thread its own filter found at its match in the read whose 480 events hold it, though its newest post is past them', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      api.unindexed.add(a.id)
      for (let n = 0; n < 500; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev', { text: `quiet ${n + i}` })))
      await team.reply(a.id, { text: 'unrelated' })
      const p1 = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: cursor })
      expect(ids(p1)).toEqual([a.id])
      expect(p1.more).toBe(true)
      const p2 = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: p1.cursor })
      expect(ids(p2)).toEqual([])
      expect(p2.more).toBeUndefined()
      // A wait from the same cursor answers exactly what follows the place the read put the thread off at.
      const posts = async (from: string) => {
        const out: string[] = []
        let at = from
        for (let n = 0; n < 15; n++) {
          const page = await handleOn(api).poll({ channel: 'dev', after: at })
          out.push(...page.events.map((event) => event.message!.id))
          if (page.events.length === 0) break
          at = page.cursor
        }
        return out
      }
      expect(await posts(p1.cursor)).toEqual((await posts(cursor)).slice(480))
    }, 60_000)

    it("lists a thread its own filter found at its match in the read that reads its row, and goes on from right before the first thread it didn't read", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const { cursor } = await team.threads({ channel: 'dev/', text: 'failed' })
      await pause()
      const z = await team.post('dev/web', { text: 'build Z failed' })
      api.unindexed.add(z.id)
      const made: string[] = []
      for (let n = 0; n < 50; n++) {
        const p = await team.post('dev/web', { text: `build ${n} failed` })
        api.unindexed.add(p.id)
        made.push(p.id)
      }
      await team.reply(z.id, { text: 'unrelated' })
      const p1 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: cursor, limit: 100 })
      // Z is listed at its match, and shown by its reply, the latest post of it the read saw.
      expect(ids(p1)).toEqual([...made.slice(0, 49), z.id])
      expect(p1.more).toBe(true)
      const p2 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: p1.cursor, limit: 100 })
      expect(ids(p2)).toEqual([made[49]])
      expect(p2.more).toBeUndefined()
    }, 30_000)

    it("lists each thread once across a cut of a channel's thread list and the feed read after it", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the start' })
      await pause()
      const made: string[] = []
      for (let n = 0; n < 102; n++) {
        made.push((await team.post('dev', { text: `build ${n} failed` })).id)
        await pause()
      }
      const collected: string[] = []
      let cursor = start.id
      for (let reads = 0; reads < 30; reads++) {
        const page = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: cursor, limit: 5 })
        collected.push(...ids(page))
        cursor = page.cursor
        if (page.threads.length === 0 && !page.more) break
      }
      expect(collected).toEqual(made)
    }, 60_000)

    it("says more on a full page of a read after a cursor that stopped before the feed's end", async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await team.threads({ channel: 'dev', text: 'failed' })
      for (const name of ['A', 'B', 'C']) await team.post('dev', { text: `build ${name} failed` })
      const p1 = await team.threads({ channel: 'dev', text: 'failed', after: cursor, limit: 2 })
      expect(p1.threads).toHaveLength(2)
      expect(p1.more).toBe(true)
      const p2 = await team.threads({ channel: 'dev', text: 'failed', after: p1.cursor, limit: 2 })
      expect(p2.threads).toHaveLength(1)
      expect(p2.more).toBeUndefined()
    })

    it('lists a thread at its match and again in the read that sees a later post of it the search answers', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      await pause()
      const b = await team.post('dev', { text: 'build B failed' })
      await pause()
      await team.reply(a.id, { text: 'unrelated' })
      const collected: string[] = []
      let at = cursor
      for (let reads = 0; reads < 5; reads++) {
        const page = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: at, limit: 1 })
        collected.push(...ids(page))
        at = page.cursor
        if (page.threads.length === 0 && !page.more) break
      }
      // A at its match, B, then A again at its reply, which the search answers it for.
      expect(collected).toEqual([a.id, b.id, a.id])
    })

    it("starts a read in one channel at its own feed's place, and from a time, a message or another feed's cursor by its thread list", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const warm = await team.post('dev', { text: 'warm up' })
      const y = (await handleOn(api).threads({ channel: 'dev', text: 'failed' })).cursor
      const x = (await handleOn(api).threads({ channel: 'dev/', text: 'failed' })).cursor
      const c = (await handleOn(api).poll({ channel: 'dev' })).cursor
      expect([y, x, c].map((cursor) => cursor.slice(0, 3))).toEqual(['y1.', 'x1.', 'c1.'])
      await pause()
      const m = await team.post('dev', { text: 'build M failed' })
      await pause()
      const n = await team.post('dev', { text: 'build N failed' })
      const listings = () => api.requests.filter((request) => /^GET .*\/threads$/.test(request)).length
      for (const after of [y, c]) {
        api.requests.length = 0
        expect(ids(await handleOn(api).threads({ channel: 'dev', text: 'failed', after })), after).toEqual([m.id, n.id])
        expect(listings(), after).toBe(0)
      }
      for (const after of [x, warm.id, (Date.parse(m.createdAt) - 1).toString(36)]) {
        api.requests.length = 0
        const page = await handleOn(api).threads({ channel: 'dev', text: 'failed', after })
        expect(ids(page), after).toEqual([m.id, n.id])
        expect(listings(), after).toBeGreaterThan(0)
        // Through every thread: the channel's feed as it was before the listing, which the next read goes on by.
        expect(page.cursor, after).toMatch(/^y1\./)
      }
    })

    it('starts a read under a pattern right after the newest of its newest 100 events at or before a message or a time, leaving the message out', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      await pause()
      const whole = (await handleOn(api).threads({ text: 'failed' })).cursor
      expect(whole).toMatch(/^x1\./)
      await pause()
      const d = await team.post('dev', { text: 'build D failed' })
      await pause()
      const a = await team.post('dev/web', { text: 'build A failed' })
      for (const after of [d.id, Date.parse(d.createdAt).toString(36)]) expect(ids(await handleOn(api).threads({ channel: 'dev/', text: 'failed', after })), after).toEqual([a.id])
      // The board's cursor is another feed's to a pattern: the API refuses it, and the read goes on from its time.
      expect(ids(await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: whole }))).toEqual([d.id, a.id])
    })

    it('refuses a read under a pattern or in every channel after a message or a time its feed\'s newest 100 events don\'t reach, saying how to go on, and asks the search nothing', async () => {
      const refusal = { status: 501, message: expect.stringContaining('read without --after and page back with --before, or go on from a cursor a read or a wait gave') }
      // More than 100 events since the message.
      const api = feedApi()
      const team = handleOn(api)
      const d = await team.post('dev', { text: 'the start' })
      await pause()
      for (let n = 0; n < 101; n += 50) await Promise.all(Array.from({ length: Math.min(50, 101 - n) }, (_, i) => team.post('dev/web', { text: `build ${n + i} failed` })))
      api.requests.length = 0
      for (const channel of ['dev/', undefined]) {
        await expect(team.threads({ ...(channel ? { channel } : {}), text: 'failed', after: d.id }), String(channel)).rejects.toMatchObject(refusal)
        await expect(team.threads({ ...(channel ? { channel } : {}), text: 'failed', after: (Date.parse(d.createdAt) - 86_400_000).toString(36) }), String(channel)).rejects.toMatchObject(refusal)
      }
      expect(searches(api)).toBe(0)
      // A time before a board's first message: no event of its feed is at or before it.
      const fresh = feedApi()
      const first = await handleOn(fresh).post('dev', { text: 'build failed' })
      await handleOn(fresh).post('dev', { text: 'build failed again' })
      await expect(handleOn(fresh).threads({ channel: 'dev/', text: 'failed', after: (Date.parse(first.createdAt) - 1).toString(36) })).rejects.toMatchObject(refusal)
      // An API that reads no newest events.
      const old = fakeMessageboard({ inlineThreadMessages: true, boardFeed: true })
      const start = await handleOn(old).post('dev', { text: 'the start' })
      await handleOn(old).post('dev', { text: 'build failed' })
      await expect(handleOn(old).threads({ channel: 'dev/', text: 'failed', after: start.id })).rejects.toMatchObject(refusal)
    }, 30_000)

    it("starts right after a message's own post under a pattern, the board's first message included", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, boardFeed: true, feedLast: true })
      const team = handleOn(api)
      // Nothing before it on the board: no event is at or before its time.
      const first = await team.post('dev', { text: 'the first message' })
      const a = await team.post('dev/web', { text: 'build A failed' })
      expect(ids(await team.threads({ channel: 'dev/', text: 'failed', after: first.id }))).toEqual([a.id])
    })

    it("goes on from a lost cursor's time: in a channel by its thread list, and under a pattern only where its feed's newest events place it", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const x = await team.post('dev', { text: 'build X failed' })
      await pause()
      const y = (await handleOn(api).threads({ channel: 'dev', text: 'failed' })).cursor
      const p = (await handleOn(api).threads({ channel: 'dev/', text: 'failed' })).cursor
      await pause()
      const z = await team.post('dev', { text: 'build Z failed' })
      await pause()
      const w = await team.post('dev', { text: 'build W failed' })
      // Every event up to the one of z's post: what follows both cursors is gone.
      api.expireBefore(Date.parse(w.createdAt) - 1)
      api.requests.length = 0
      // X, before the cursor, isn't listed: the read goes on from the cursor's time, not the oldest event kept.
      expect(ids(await handleOn(api).threads({ channel: 'dev', text: 'failed', after: y }))).toEqual([z.id, w.id])
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request)).length).toBeGreaterThan(0)
      // Under a pattern, what was at or before its time expired with it: nothing in the feed places it.
      await expect(handleOn(api).threads({ channel: 'dev/', text: 'failed', after: p })).rejects.toMatchObject({ status: 501 })
      // A time older than the feed keeps: in a channel from its thread list, under a pattern 501.
      const old = (Date.now() - 31 * 86_400_000).toString(36)
      expect(ids(await handleOn(api).threads({ channel: 'dev', text: 'failed', after: old }))).toEqual([x.id, z.id, w.id])
      await expect(handleOn(api).threads({ channel: 'dev/', text: 'failed', after: old })).rejects.toMatchObject({ status: 501 })
    })

    it("decides a thread's labels by its root as it is when the read decides, not as a read by ID earlier in that read had it", async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const r = await team.post('dev', { text: 'build R' })
      // Its post's message left out: the read reads it by ID, with its thread's row, on its first page.
      api.unshown.add(r.id)
      await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev', { text: `quiet ${i}` })))
      const plain = as(api, 'user:u_jb')
      let changed = false
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const response = await plain(input, init)
        // Right after that read: its root's labels change, and a reply the search doesn't have yet says it, which a
        // later page of the same read holds.
        if (!changed && new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith(`/messages/${r.id}`)) {
          changed = true
          await team.label(r.id, { set: { kind: 'bug' } })
          api.unindexed.add((await team.reply(r.id, { text: 'build failed' })).id)
        }
        return response
      }
      const page = await board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).threads({ channel: 'dev', text: 'failed', label: { kind: 'bug' }, after: cursor })
      expect(changed).toBe(true)
      expect(ids(page)).toEqual([r.id])
    })

    it('decides a root post by its own labels as its row has them when the read decides: one whose label went is not listed', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      // A root the search doesn't have yet: only the read's own filter finds it.
      const r = await team.post('dev', { text: 'build R failed', labels: { kind: 'bug' } })
      api.unindexed.add(r.id)
      const plain = as(api, 'user:u_jb')
      let removed = false
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        const response = await plain(input, init)
        // Right after the feed's page with its message, before its row is read: its label goes.
        if (!removed && response.ok && url.pathname.endsWith('/changes') && url.searchParams.get('include') === 'message' && (await response.clone().text()).includes(r.id)) {
          removed = true
          await team.label(r.id, { unset: ['kind'] })
        }
        return response
      }
      const page = await board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).threads({ channel: 'dev', text: 'failed', label: { kind: 'bug' }, after: cursor })
      expect(removed).toBe(true)
      expect(ids(page)).toEqual([])
    })

    it("reads a message the feed left out once in a read, where a shown thread's summary needs it past where the read stopped", async () => {
      // Pages of 100 events, so the fifth search stops the read inside a page.
      const api = feedApi({ feedStretch: 100 })
      const team = handleOn(api)
      await team.post('dev/web', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev/', text: 'failed' })
      await pause()
      const m = await team.post('dev/web', { text: 'build M failed' })
      api.unindexed.add(m.id)
      for (let n = 0; n < 10; n++) await team.reply(m.id, { text: `unrelated ${n}` })
      // 499 threads more: the fifth search, at the 500th thread, stops the read in the page that holds M's last reply.
      for (let n = 0; n < 499; n += 50) await Promise.all(Array.from({ length: Math.min(50, 499 - n) }, (_, i) => team.post('dev/web', { text: `quiet ${n + i}` })))
      const last = await team.reply(m.id, { text: 'unrelated at last' })
      api.unshown.add(last.id)
      for (let n = 0; n < 10; n++) await team.post('dev/web', { text: `after ${n}` })
      api.requests.length = 0
      const page = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: cursor })
      expect(ids(page)).toEqual([m.id])
      expect(page.more).toBe(true)
      expect(page.threads[0]!.last?.id).toBe(last.id)
      // Read by ID for the page it's on, and not again for M's summary.
      expect(api.requests.filter((request) => request.endsWith(`/messages/${last.id}`))).toHaveLength(1)
    }, 60_000)

    it("learns one channel's ID from the feed it read, not from a shown thread's row that names another", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const o = await team.post('ops', { text: 'elsewhere' })
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      api.unindexed.add(a.id)
      const plain = as(api, 'user:u_jb')
      const ops = ((await (await plain(`${API}/v1/messageboard/boards/General/messages/${o.id}`)).json()) as { thread: { channelId: string } }).thread.channelId
      // The thread's row says it moved to ops since its post.
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const response = await plain(input, init)
        if (!new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith(`/messages/${a.id}`)) return response
        const found = (await response.json()) as { thread: { channelId: string } }
        return Response.json({ ...found, thread: { ...found.thread, channelId: ops } })
      }
      const moved = board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
      const page = await moved.threads({ channel: 'dev', text: 'failed', after: cursor })
      expect(page.threads.map((thread) => [thread.message.id, thread.message.channel])).toEqual([[a.id, 'ops']])
      const later = await team.post('dev', { text: 'later' })
      expect((await moved.poll({ channel: 'dev', after: page.cursor })).events.map((event) => event.message?.id)).toEqual([later.id])
    })

    it('shows a page by the newest post of each thread this read saw, not by a newer one past it', async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev', text: 'failed' })
      await pause()
      const a = await team.post('dev', { text: 'build A failed' })
      const b = await team.post('dev', { text: 'build B failed' })
      await team.reply(a.id, { text: 'unrelated' })
      for (let n = 0; n < 500; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev', { text: `quiet ${n + i}` })))
      // Past the read's 480 events: its row's newest message is one the read didn't see.
      await team.reply(a.id, { text: 'unrelated again' })
      const page = await handleOn(api).threads({ channel: 'dev', text: 'failed', after: cursor })
      expect(page.more).toBe(true)
      expect(ids(page)).toEqual([b.id, a.id])
    }, 60_000)

    it("goes on from a search's own channel place in a wait in one thread, past a reply posted before the search's head", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const root = await team.post('dev', { text: 'build failed' })
      await pause()
      const plain = as(api, 'user:u_jb')
      let early: { id: string } | undefined
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        // Right before the search's head is read: after the search's time, and before its cursor.
        if (early === undefined && url.pathname.endsWith('/changes') && url.searchParams.get('from') === 'latest') {
          await pause()
          early = await team.reply(root.id, { text: 'posted before the head' })
        }
        return plain(input, init)
      }
      const { cursor } = await board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).threads({ channel: 'dev', re: root.id, text: 'failed' })
      expect(cursor).toMatch(/^y1\./)
      expect(early).toBeDefined()
      expect((await handleOn(api).poll({ channel: 'dev', re: root.id, after: cursor })).events.map((event) => event.message?.id)).toEqual([])
      const later = await team.reply(root.id, { text: 'posted after' })
      expect((await handleOn(api).poll({ channel: 'dev', re: root.id, after: cursor })).events.map((event) => event.message?.id)).toEqual([later.id])
    })

    it("refuses a read after a channel's own API cursor whose events expired, which carries no time to go on from", async () => {
      const api = feedApi()
      const team = handleOn(api)
      await team.post('dev', { text: 'build O failed' })
      const { cursor } = await handleOn(api).poll({ channel: 'dev' })
      expect(cursor).toMatch(/^c1\./)
      await pause()
      await team.post('dev', { text: 'build N failed' })
      await pause()
      const m = await team.post('dev', { text: 'build M failed' })
      api.expireBefore(Date.parse(m.createdAt) - 1)
      await expect(handleOn(api).threads({ channel: 'dev', text: 'failed', after: cursor })).rejects.toMatchObject({ status: 410, code: 'cursor_expired' })
      // As a wait from it is.
      await expect(handleOn(api).poll({ channel: 'dev', after: cursor })).rejects.toMatchObject({ status: 410, code: 'cursor_expired' })
    })

    it("reads a post's message by ID where the feed left it out, 20 a read, and goes on from right before the next one", async () => {
      const api = feedApi()
      const team = handleOn(api)
      const { cursor } = await team.threads({ channel: 'dev/', text: 'failed' })
      await pause()
      const z = await team.post('dev/web', { text: 'build Z failed' })
      api.unindexed.add(z.id)
      const made: string[] = []
      for (let n = 0; n < 21; n++) {
        const p = await team.post('dev/web', { text: `build ${n} failed` })
        api.unindexed.add(p.id)
        api.unshown.add(p.id)
        made.push(p.id)
      }
      await team.reply(z.id, { text: 'unrelated' })
      const p1 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: cursor, limit: 100 })
      expect(ids(p1)).toEqual([z.id, ...made.slice(0, 20)])
      expect(p1.more).toBe(true)
      const p2 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: p1.cursor, limit: 100 })
      expect(ids(p2)).toEqual(made.slice(20))
      expect(p2.more).toBeUndefined()
    })

    it('asks at most 5 searches in a read after a cursor, each of 100 threads but the last, and stops right after the post its fifth was asked at, listing what it found', async () => {
      // Pages of 100 events, so 5 searches are spent inside a read's 10 pages.
      const api = feedApi({ feedStretch: 100 })
      const team = handleOn(api)
      await team.post('dev/web', { text: 'warm up' })
      const { cursor } = await handleOn(api).threads({ channel: 'dev/', text: 'failed' })
      await pause()
      for (let n = 0; n < 450; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev/web', { text: `quiet ${n + i}` })))
      const m = await team.post('dev/web', { text: 'build M failed' })
      api.unindexed.add(m.id)
      for (let n = 0; n < 100; n += 50) await Promise.all(Array.from({ length: 50 }, (_, i) => team.post('dev/web', { text: `later ${n + i}` })))
      await team.reply(m.id, { text: 'unrelated' })
      api.requests.length = 0
      const p1 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: cursor })
      expect(searches(api)).toBe(5)
      expect(ids(p1)).toEqual([m.id])
      expect(p1.more).toBe(true)
      api.requests.length = 0
      const p2 = await handleOn(api).threads({ channel: 'dev/', text: 'failed', after: p1.cursor })
      expect(ids(p2)).toEqual([])
      expect(p2.more).toBeUndefined()
      expect(searches(api)).toBe(1)
    }, 60_000)

    it("goes on from a cursor's time in a wait where its events expired, as a read does: a channel's and a pattern's", async () => {
      for (const channel of ['dev', 'dev/']) {
        const api = feedApi()
        const team = handleOn(api)
        await team.post('dev', { text: 'build X failed' })
        const { cursor } = await handleOn(api).threads({ channel, text: 'failed' })
        expect(cursor, channel).toMatch(channel === 'dev' ? /^y1\./ : /^x1\./)
        await pause()
        await team.post('dev', { text: 'build Z failed' })
        await pause()
        const w = await team.post('dev', { text: 'build W failed' })
        api.expireBefore(Date.parse(w.createdAt) - 1)
        expect((await handleOn(api).poll({ channel, text: 'failed', after: cursor })).events.map((event) => event.message?.id), channel).toEqual([w.id])
      }
    })

    it('finds threads by a mention after a cursor', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'build D failed' })
      await pause()
      const a = await team.post('dev', { text: '@julian/claude build A failed' })
      await pause()
      await team.post('dev', { text: 'build B failed' })
      await pause()
      await team.reply(a.id, { text: 'unrelated' })
      expect(ids(await team.threads({ channel: 'dev', mentions: 'julian/', after: a.id }))).toEqual([a.id])
    })

    it('asks the search about the oldest threads first, 100 at a time, until limit match', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the cursor' })
      await pause()
      const made: string[] = []
      for (let n = 0; n < 150; n++) {
        made.push((await team.post('dev', { text: n === 119 ? 'the one that failed' : `quiet ${n}` })).id)
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', text: 'failed', after: start.id, limit: 1 }))).toEqual([made[119]])
      expect(searches(api)).toBe(2)
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toHaveLength(2)
    }, 30_000)

    it('refuses text after a cursor more than 1,000 threads back, after 10 pages of the listing and no search', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the cursor' })
      await pause()
      for (let n = 0; n < 1001; n += 50) await Promise.all(Array.from({ length: Math.min(50, 1001 - n) }, (_, i) => team.post('dev', { text: `quiet ${n + i}` })))
      api.requests.length = 0
      await expect(team.threads({ channel: 'dev', text: 'failed', after: start.id })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('more than 1,000 threads back') })
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toHaveLength(10)
      expect(searches(api)).toBe(0)
    }, 60_000)

    it('finds a thread by text in the one reply its --re names, from that reply alone', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const root = await team.post('dev', { text: 'deploy' })
      const x = await team.reply(root.id, { text: 'deploy failed' })
      const y = await team.reply(root.id, { text: 'other' })
      api.requests.length = 0
      expect(ids(await team.threads({ re: x.id, text: 'failed' }))).toEqual([root.id])
      expect(ids(await team.threads({ re: y.id, text: 'deploy' }))).toEqual([])
      expect(searches(api)).toBe(0)
      expect(api.requests.filter((request) => /\/threads\/[^/]+\/messages/.test(request))).toEqual([])
    })

    it('finds text of 1 or 2 characters, mentions, an author and a source in one thread, by reading it whole', async () => {
      for (const search of [true, false]) {
        const api = fakeMessageboard({ search })
        const team = handleOn(api)
        const ada = handleOn(api, 'user:u_ada')
        // What it looks for is only in the reply between the root and the newest one.
        const root = await ada.post('dev', { text: 'deploy is red' })
        await ada.reply(root.id, { text: 'cc @julian, it failed' })
        await ada.reply(root.id, { text: 'never mind' })
        for (const filter of [{ text: 'fa' }, { mentions: 'me' }, { by: 'ada' }, { from: 'board' }, { text: 'failed' }])
          expect(ids(await team.threads({ re: root.id, ...filter })), `${JSON.stringify(filter)}, search ${search}`).toEqual([root.id])
        expect(ids(await team.threads({ re: root.id, by: 'julian' })), `search ${search}`).toEqual([])
      }
    })

    it("reads on from a read after a cursor that stopped at its limit, to the threads it didn't list", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the cursor' })
      await pause()
      const first = await team.post('dev', { text: 'build one failed' })
      await pause()
      const second = await team.post('dev', { text: 'build two failed' })
      const page = await team.threads({ channel: 'dev', text: 'failed', after: start.id, limit: 1 })
      expect(ids(page)).toEqual([first.id])
      const next = await team.threads({ channel: 'dev', text: 'failed', after: page.cursor, limit: 1 })
      expect(ids(next)).toEqual([second.id])
      expect(ids(await team.threads({ channel: 'dev', text: 'failed', after: next.cursor, limit: 1 }))).toEqual([])
    })

    it("answers a channel's search that finds nothing with a cursor at the channel's activity, which a read after it goes on from", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      for (let n = 0; n < 1001; n += 50) await Promise.all(Array.from({ length: Math.min(50, 1001 - n) }, (_, i) => team.post('dev', { text: `quiet ${n + i}` })))
      await pause()
      const { cursor } = await team.threads({ channel: 'dev', text: 'needle' })
      await pause()
      const found = await team.post('dev', { text: 'a needle at last' })
      expect(ids(await team.threads({ channel: 'dev', text: 'needle', after: cursor }))).toEqual([found.id])
    }, 60_000)

    it('searches one thread by --re after a cursor when it is active since, and asks nothing more when it is not', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const root = await team.post('dev', { text: 'a long thread' })
      const before = await team.reply(root.id, { text: 'the cursor' })
      await pause()
      for (let n = 0; n < 105; n += 35) await Promise.all(Array.from({ length: 35 }, (_, i) => team.reply(root.id, { text: n + i === 50 ? 'a needle' : `reply ${n + i}` })))
      const last = await team.reply(root.id, { text: 'the end' })
      api.requests.length = 0
      expect(ids(await team.threads({ re: root.id, text: 'needle', after: before.id }))).toEqual([root.id])
      expect(searches(api)).toBe(1)
      expect(api.requests.filter((request) => /\/threads\/[^/]+\/messages/.test(request))).toEqual([])
      api.requests.length = 0
      expect(ids(await team.threads({ re: root.id, text: 'needle', after: last.id }))).toEqual([])
      expect(searches(api)).toBe(0)
    })

    it("names the threads a read after a cursor lists by the first and newest messages the search answered with", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the cursor' })
      await pause()
      for (let n = 0; n < 10; n++) {
        const root = await team.post('dev', { text: `build ${n} failed` })
        await team.reply(root.id, { text: 'retried' })
      }
      await team.threads({ channel: 'dev' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', text: 'failed', after: start.id }))).toHaveLength(10)
      // The one message read is the cursor's, for its time.
      expect(api.requests.filter((request) => /^GET .*\/messages\/[^/]+$/.test(request)).filter((request) => !request.includes(start.id))).toEqual([])
    })

    it('takes any number of labels in one thread, which it matches itself', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`k${n}`, 'v']))
      const root = await team.post('dev', { text: 'osprey nests', labels: six })
      const reply = await team.reply(root.id, { text: 'osprey seen' })
      for (const re of [reply.id, root.id]) expect(ids(await team.threads({ re, text: 'osprey', label: six })), re).toEqual([root.id])
    })

    it("keeps a task thread's labels in one thread after its root is deleted, as the search does", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const { task } = await team.tasks.create('dev', { text: 'ship it' })
      const reply = await team.reply(task.id, { text: 'a needle here' })
      await team.delete(task.id)
      const canceled = { 'board.task': 'canceled' }
      expect(ids(await team.threads({ re: task.id, text: 'needle', label: canceled }))).toEqual([task.id])
      expect(ids(await team.threads({ re: task.id, text: 'ne', label: canceled }))).toEqual([task.id])
      expect(ids(await team.threads({ re: reply.id, text: 'needle', label: canceled }))).toEqual([task.id])
    })

    it('lists a thread read by --re after a cursor by its latest activity, not its newest match', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      // The label is on a reply before the cursor, and the thread is active after it.
      const root = await team.post('dev', { text: 'deploy failed' })
      const labeled = await team.reply(root.id, { text: 'a bug', labels: { kind: 'bug' } })
      await pause()
      await team.reply(root.id, { text: 'later' })
      expect(ids(await team.threads({ re: root.id, label: { kind: 'bug' }, after: labeled.id }))).toEqual([root.id])
    })

    it("answers a reply's --re with a label on its root, and not when the root is deleted", async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const root = await team.post('dev', { text: 'deploy failed', labels: { kind: 'bug' } })
      const x = await team.reply(root.id, { text: 'deploy retried' })
      api.requests.length = 0
      expect(ids(await team.threads({ re: x.id, label: { kind: 'bug' } }))).toEqual([root.id])
      expect(api.requests.filter((request) => /\/threads\/[^/]+\/messages/.test(request))).toEqual([])
      await team.delete(root.id)
      expect(ids(await team.threads({ re: x.id, label: { kind: 'bug' } }))).toEqual([])
    })

    it('reads one page of the channel for text under 3 characters, and where the team has no search, which it asks once', async () => {
      for (const search of [true, false]) {
        const api = fakeMessageboard({ search, inlineThreadMessages: true })
        const team = handleOn(api)
        const { literal, lookalike } = await seed(team)
        api.requests.length = 0
        // Short text is looked for at the ends of one page of the channel's threads: the reply under a newer one isn't found.
        const short = await team.threads({ channel: 'dev', text: 'ON' })
        expect([ids(short), short.scanned], `search ${search}`).toEqual([[literal.id, lookalike.id], 3])
        expect(await team.threads({ channel: 'dev', text: 'mé' }), `search ${search}`).toMatchObject({ threads: [], scanned: 3 })
        expect(searches(api)).toBe(0)
      }
      const api = fakeMessageboard({ search: false, inlineThreadMessages: true })
      const team = handleOn(api)
      const { literal, lookalike } = await seed(team)
      api.requests.length = 0
      // Without search, longer text is read the same way: a match under a newer reply isn't found.
      const page = await team.threads({ channel: 'dev', text: 'DEPLOY failed' })
      expect([ids(page), page.scanned]).toEqual([[literal.id, lookalike.id], 3])
      expect(await team.threads({ channel: 'dev', text: 'crème BRÛLÉE' })).toMatchObject({ threads: [], scanned: 3 })
      // The 404 is asked for once.
      expect(searches(api)).toBe(1)
      // And what only the search reads is refused: the whole board, and text with a label.
      await expect(team.threads({ text: 'deploy' })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('reading every channel at once') })
      await expect(team.threads({ channel: 'dev', text: 'deploy', label: { kind: 'bug' } })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('and a label yet') })
      expect(searches(api)).toBe(1)
    })

    it("counts text in characters, as the API's search does: two of them in three UTF-16 units read one page of the channel", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const rocket = await team.post('dev', { text: 'launch 🚀a now' })
      await team.post('dev', { text: 'nothing to see' })
      api.requests.length = 0
      const page = await team.threads({ channel: 'dev', text: '🚀a' })
      expect([ids(page), page.scanned]).toEqual([[rocket.id], 2])
      expect(searches(api)).toBe(0)
      // Where only the search reads, it's refused as shorter text is.
      const refusal = (channel: string | undefined, text: string) =>
        team.threads({ ...(channel ? { channel } : {}), text }).then(
          () => null,
          (error: { status: number; code: string; message: string }) => ({ status: error.status, code: error.code, message: error.message }),
        )
      for (const channel of ['dev/', undefined]) {
        const short = await refusal(channel, 'ab')
        expect(short, String(channel)).toMatchObject({ status: 501, code: 'not_supported' })
        expect(await refusal(channel, '🚀a'), String(channel)).toEqual(short)
      }
      expect(searches(api)).toBe(0)
      // Three characters, six units: the search.
      await team.threads({ channel: 'dev', text: '🚀🚀🚀' })
      expect(searches(api)).toBe(1)
    })

    it("refuses search text as Vercel's API counts it, in characters: the fake too", async () => {
      const api = fakeMessageboard()
      await handleOn(api).post('dev', { text: 'hello' })
      const search = async (text: string) => {
        const answer = await as(api, 'user:u_jb')(`${API}/v1/messageboard/boards/brd_test/search?teamId=team_test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
        return [answer.status, answer.ok ? null : ((await answer.json()) as { error: { code: string } }).error.code]
      }
      expect(await search('🚀a')).toEqual([400, 'text_too_short'])
      expect(await search('🚀'.repeat(101))).toEqual([200, null])
      expect(await search('a'.repeat(201))).toEqual([400, 'invalid_request'])
    })

    /** `count` imported authors who all go by one handle on the board, and the handle. */
    async function sameHandle(api: ReturnType<typeof fakeMessageboard>, count: number) {
      const pong = handleOn(api, 'project:prj_pong:production')
      await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
      for (let n = 0; n < count; n++) {
        const author = { id: `slack:user:U${n}`, handle: 'sam', name: 'Sam', avatar: null, isBot: false }
        await pong.syncImport({ op: 'post', author, from: 'slack', channel: 'dev', text: `build ${n} failed`, origin: { thread: `slack:C1:${n}`, subthread: null, message: String(n), context: null } })
      }
      const handles = new Set((await handleOn(api).actors({ limit: 500 })).actors.filter((actor) => actor.id.includes('+slack:user:U')).map((actor) => actor.handle))
      expect(handles.size).toBe(1)
      return [...handles][0]!
    }

    it('refuses --by that names more than the 50 authors the search takes, before it asks, and sends 50', async () => {
      const api = fakeMessageboard({ namesNarrowed: false })
      const by = await sameHandle(api, 60)
      const team = handleOn(api)
      api.requests.length = 0
      const refused = team.threads({ channel: 'dev', text: 'failed', by })
      await expect(refused).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('more than 50 authors') })
      await expect(refused).rejects.toMatchObject({ message: expect.not.stringContaining(by) })
      expect(searches(api)).toBe(0)
      const fifty = fakeMessageboard({ namesNarrowed: false })
      const named = await sameHandle(fifty, 50)
      const { team: sending, bodies } = searchBodies(fifty)
      expect(ids(await sending.threads({ channel: 'dev', text: 'failed', by: named }))).toHaveLength(50)
      expect(bodies).toHaveLength(1)
      expect((bodies[0]!.by as { actors: string[] }).actors).toHaveLength(50)
    })

    it('refuses --by that names more than 50 authors after a cursor too, before it searches', async () => {
      const api = fakeMessageboard({ namesNarrowed: false, inlineThreadMessages: true })
      const team = handleOn(api)
      const start = await team.post('dev', { text: 'the cursor' })
      await pause()
      const by = await sameHandle(api, 60)
      api.requests.length = 0
      await expect(team.threads({ channel: 'dev', text: 'failed', by, after: start.id })).rejects.toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('more than 50 authors') })
      expect(searches(api)).toBe(0)
    })
  })

  describe('a read by mention', () => {
    const ids = (page: { threads: { message: { id: string } }[] }) => page.threads.map((thread) => thread.message.id)
    const searches = (api: ReturnType<typeof fakeMessageboard>) => api.requests.filter((request) => /^POST .*\/search$/.test(request)).length

    it("finds threads by a mention in any message of theirs, in a channel, under a pattern and in every channel, by the API's search", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      const val = handleOn(api, 'user:u_val')
      const a = await val.post('dev', { text: 'checkout is slow' })
      await val.reply(a.id, { text: '@julian/claude look' })
      await val.reply(a.id, { text: 'never mind' })
      const b = await val.post('dev/web', { text: '@julian/claude here too' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', mentions: 'julian/' }))).toEqual([a.id])
      expect(ids(await team.threads({ channel: 'dev/', mentions: 'julian/' })).sort()).toEqual([a.id, b.id].sort())
      expect(ids(await team.threads({ mentions: 'julian/' })).sort()).toEqual([a.id, b.id].sort())
      expect(searches(api)).toBe(3)
      expect(api.requests.filter((request) => /^GET .*\/threads$/.test(request))).toEqual([])
    })

    it('sends a mention as the API\'s search takes it: you by ID and handle, a name with who goes by it, an ID with the handle it goes by, and with a trailing / what is under each', async () => {
      const api = fakeMessageboard()
      const bodies: Record<string, unknown>[] = []
      const plain = as(api, 'user:u_jb')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/search')) bodies.push(JSON.parse(String(init?.body)))
        return plain(input, init)
      }
      const team = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
      await team.post('dev', { text: 'hello' })
      const sent = async (mentions: string) => {
        bodies.length = 0
        await team.threads({ channel: 'dev', mentions })
        expect(bodies, mentions).toHaveLength(1)
        return bodies[0]!.mentions as { terms?: string[]; prefixes?: string[] }
      }
      expect(await sent('me')).toEqual({ terms: ['vercel:user:u_jb', 'julian'] })
      const julian = await sent('julian')
      expect(julian.terms).toEqual(expect.arrayContaining(['julian', 'vercel:user:u_jb']))
      expect(julian).not.toHaveProperty('prefixes')
      const under = await sent('julian/')
      expect(under.terms).toEqual(julian.terms)
      expect(under.prefixes).toEqual(expect.arrayContaining(['julian/', 'vercel:user:u_jb+']))
      expect(await sent('vercel:user:u_jb')).toEqual({ terms: ['vercel:user:u_jb', 'julian'] })
      expect(await sent('vercel:user:u_jb/')).toEqual({ terms: ['vercel:user:u_jb', 'julian'], prefixes: ['vercel:user:u_jb+', 'julian/'] })
    })

    it('finds threads by a mention with text, labels, an author and after a cursor', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      const ada = handleOn(api, 'user:u_ada')
      const bug = await ada.post('dev', { text: 'the build broke', labels: { kind: 'bug' } })
      await ada.reply(bug.id, { text: '@julian deploy is red' })
      await team.post('dev', { text: '@julian a note to self, no deploy' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', mentions: 'me', text: 'is red' }))).toEqual([bug.id])
      expect(ids(await team.threads({ channel: 'dev', mentions: 'me', label: { kind: 'bug' } }))).toEqual([bug.id])
      expect(ids(await team.threads({ channel: 'dev', mentions: 'me', by: 'ada' }))).toEqual([bug.id])
      expect(searches(api)).toBe(3)
    })

    it("expands a name by the handle the board shows: an import its API names alike is someone else", async () => {
      const api = fakeMessageboard({ platformHandles: true })
      const team = handleOn(api)
      const pong = handleOn(api, 'project:prj_pong:production')
      await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
      const author = { id: 'slack:user:U9', handle: 'julian', name: 'Julian on Slack', avatar: null, isBot: false }
      await pong.syncImport({ op: 'post', author, from: 'slack', channel: 'dev', text: 'hi from slack' })
      const imported = (await team.actors()).actors.find((actor) => actor.id.endsWith('+slack:user:U9'))!
      expect(imported.handle).toBe('pong/julian')
      await team.post('dev', { text: `cc @[${imported.id}]` })
      const typed = await team.post('dev', { text: 'cc @julian' })
      expect(ids(await team.threads({ channel: 'dev', mentions: 'julian' }))).toEqual([typed.id])
    })

    it('answers a mention of nothing, or of more than the search takes once written as it sends it, without a request', async () => {
      const api = fakeMessageboard()
      const team = handleOn(api)
      await team.post('dev', { text: 'hello' })
      api.requests.length = 0
      expect(ids(await team.threads({ channel: 'dev', mentions: '' }))).toEqual([])
      await expect(team.threads({ channel: 'dev', mentions: 'a'.repeat(601) })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('more than 600 characters') })
      // What is under a name is one character longer than it.
      await expect(team.threads({ channel: 'dev', mentions: `${'a'.repeat(600)}/` })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('more than 600 characters') })
      expect(searches(api)).toBe(0)
    })

    it('reads one page of the channel for a mention where the team has no search, or with text under 3 characters', async () => {
      const without = fakeMessageboard({ search: false, inlineThreadMessages: true })
      await handleOn(without).post('dev', { text: '@julian hello' })
      expect((await handleOn(without).threads({ channel: 'dev', mentions: 'me' })).scanned).toBe(1)
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const team = handleOn(api)
      await team.post('dev', { text: '@julian deploy' })
      api.requests.length = 0
      expect((await team.threads({ channel: 'dev', mentions: 'me', text: 'de' })).scanned).toBe(1)
      expect(searches(api)).toBe(0)
    })

    it("matches a mention in a read, a tail and a wait by the same terms: an agent the API doesn't know, under a person it does, by the person with a trailing /", async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
      await handleOn(api).as('claude').post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      const ghost = await val.post('dev', { text: '@[vercel:user:u_jb+ghost] look' })
      const asking = await val.post('dev', { text: '@julian/claude look' })
      await val.post('dev', { text: 'nobody' })
      const both = async (mentions: string) => {
        const read = ids(await handleOn(api).threads({ channel: 'dev', mentions })).sort()
        const waited = (await handleOn(api).poll({ channel: 'dev', mentions, after: start })).events.flatMap((event) => (event.message ? [event.message.id] : [])).sort()
        expect(waited, mentions).toEqual(read)
        return read
      }
      for (const person of ['julian', 'vercel:user:u_jb']) {
        expect(await both(`${person}/`), person).toEqual([ghost.id, asking.id].sort())
        // No one here mentions him alone.
        expect(await both(person), person).toEqual([])
      }
      expect(await both('julian/claude')).toEqual([asking.id])
    })

    it('finds a mention of a profile under an agent by that agent with a trailing /, named by its handle or its ID, and by its own handle in full, in a read and a wait', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
      await handleOn(api).as('claude/812').post('other', { text: 'hi' })
      await handleOn(api).as('claudette').post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      // A handle typed in full is settled to the ID it has under the agent.
      const session = await val.post('dev', { text: '@julian/claude/812 look' })
      expect(session.text).toBe('@[vercel:user:u_jb+claude/812] look')
      const another = await val.post('dev', { text: '@[vercel:user:u_jb+claude/813] you too' })
      const agent = await val.post('dev', { text: '@julian/claude and you' })
      await val.post('dev', { text: '@julian/claudette not you' })
      const both = async (mentions: string) => {
        const read = ids(await handleOn(api).threads({ channel: 'dev', mentions })).sort()
        const waited = (await handleOn(api).poll({ channel: 'dev', mentions, after: start })).events.flatMap((event) => (event.message ? [event.message.id] : [])).sort()
        expect(waited, mentions).toEqual(read)
        return read
      }
      for (const named of ['julian/claude', 'vercel:user:u_jb+claude']) {
        expect(await both(`${named}/`), named).toEqual([session.id, another.id, agent.id].sort())
        // The agent's name alone is the agent.
        expect(await both(named), named).toEqual([agent.id])
      }
      expect(await both('julian/claude/812')).toEqual([session.id])
    })

    it('finds a handle left as typed by the actor ID that goes by it, in a read and a wait', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
      await handleOn(api).post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      // Settling it to an ID would pass 10,000 characters, so it stays as typed.
      const long = await val.post('dev', { text: '@julian ' + 'x'.repeat(10_000 - 8) })
      expect(long.text.startsWith('@julian ')).toBe(true)
      expect(ids(await handleOn(api).threads({ channel: 'dev', mentions: 'vercel:user:u_jb' }))).toEqual([long.id])
      expect((await handleOn(api).poll({ channel: 'dev', mentions: 'vercel:user:u_jb', after: start })).events.map((event) => event.message?.id)).toEqual([long.id])
    })

    it('fails a read by an actor ID where reading the actors list fails, on an API that names no actor by ID, so the same cursor is read again', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, actorsById: false })
      await handleOn(api).post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      const long = await val.post('dev', { text: '@julian ' + 'x'.repeat(10_000 - 8) })
      expect(long.text.startsWith('@julian ')).toBe(true)
      let failing = false
      const plain = as(api, 'user:u_val')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        if (failing && (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'GET' && url.pathname.endsWith('/actors') && !url.searchParams.has('id')) return Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 500 })
        return plain(input, init)
      }
      const reading = () => board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).poll({ channel: 'dev', mentions: 'vercel:user:u_jb', after: start })
      failing = true
      await expect(reading()).rejects.toThrow()
      failing = false
      expect((await reading()).events.map((event) => event.message?.id)).toEqual([long.id])
    })

    it('fails a read by a mention where a page of the actors list after the first fails, so the same cursor is read again', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, actorsById: false })
      await handleOn(api).as('claude').post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      const long = await val.post('dev', { text: '@julian ' + 'x'.repeat(10_000 - 8) })
      const asking = await val.post('dev', { text: '@julian/claude can you look?' })
      let failing = false
      const plain = as(api, 'user:u_val')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        const list = (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'GET' && url.pathname.endsWith('/actors') && !url.searchParams.has('id')
        // A first page of the list that says there's more, and a refusal of the page after it.
        if (failing && list && !url.searchParams.has('cursor')) return Response.json({ actors: [], cursor: 'next' })
        if (failing && list) return Response.json({ error: { code: 'invalid_cursor', message: 'gone' } }, { status: 400 })
        return plain(input, init)
      }
      const reading = (mentions: string) => board({ backend: vercel({ team: 'team_test', api: API, fetch }) }).poll({ channel: 'dev', mentions, after: start })
      failing = true
      await expect(reading('vercel:user:u_jb')).rejects.toThrow()
      await expect(reading('julian')).rejects.toThrow()
      failing = false
      // The list names only the agent under the ID, not a handle of the ID's own: with a trailing `/`, its mention is what's under it.
      expect((await reading('vercel:user:u_jb/')).events.map((event) => event.message?.id)).toEqual([asking.id])
      expect((await reading('vercel:user:u_jb')).events.map((event) => event.message?.id)).toEqual([])
      expect((await reading('julian/')).events.map((event) => event.message?.id)).toEqual([long.id, asking.id])
      expect((await reading('julian')).events.map((event) => event.message?.id)).toEqual([long.id])
    })

    it('fails a read by a name where a later page of the actors list is refused, and finds the mention once every page answers', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, actorsById: false })
      await handleOn(api).post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      const m = await val.post('dev', { text: '@[vercel:user:u_jb] can you look?' })
      let failing = false
      const plain = as(api, 'user:u_val')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        const list = (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'GET' && url.pathname.endsWith('/actors') && !url.searchParams.has('id')
        // A first page that says there's more, and a refusal of the page after it: the list is part read.
        if (failing && list && !url.searchParams.has('cursor')) return Response.json({ actors: [], cursor: 'next' })
        if (failing && list) return Response.json({ error: { code: 'forbidden', message: 'no' } }, { status: 403 })
        return plain(input, init)
      }
      // One handle, read again from the same cursor once the list answers.
      const handle = board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
      const reading = () => handle.poll({ channel: 'dev', mentions: 'julian', after: start })
      failing = true
      await expect(reading()).rejects.toThrow()
      failing = false
      expect((await reading()).events.map((event) => event.message?.id)).toEqual([m.id])
    })

    it('fails a read by a name where the actors list starts again from an expired page and is refused, so the same cursor is read again', async () => {
      const api = fakeMessageboard({ inlineThreadMessages: true, actorsById: false })
      await handleOn(api).post('other', { text: 'hi' })
      const val = handleOn(api, 'user:u_val')
      const { cursor: start } = await val.channel('dev').messages()
      const m = await val.post('dev', { text: '@[vercel:user:u_jb] can you look?' })
      let failing = false
      let firsts = 0
      const plain = as(api, 'user:u_val')
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        const list = (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'GET' && url.pathname.endsWith('/actors') && !url.searchParams.has('id')
        if (failing && list) {
          // The page after the first expired, and the list read again from its start is refused.
          if (url.searchParams.has('cursor')) return Response.json({ error: { code: 'cursor_expired', message: 'expired' } }, { status: 410 })
          if (firsts++ === 0) return Response.json({ actors: [], cursor: 'next' })
          return Response.json({ error: { code: 'forbidden', message: 'no' } }, { status: 403 })
        }
        return plain(input, init)
      }
      const handle = board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
      const reading = () => handle.poll({ channel: 'dev', mentions: 'julian', after: start })
      failing = true
      await expect(reading()).rejects.toThrow()
      expect(firsts).toBe(2)
      failing = false
      expect((await reading()).events.map((event) => event.message?.id)).toEqual([m.id])
    })
  })

  it("names a message's channel by its ID, without listing the board's channels", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    for (const channel of ['dev', 'ops', 'web']) await team.post(channel, { text: `hi ${channel}` })
    const root = await team.post('questions', { text: 'anyone?' })
    // A process that has listed nothing, as each `vb` run is: the thread a message is in, which reads the message, twice.
    const fresh = handleOn(api)
    const channelOf = async (team: ReturnType<typeof handleOn>) => (await team.threads({ re: root.id })).threads.map((thread) => thread.message.channel)
    api.requests.length = 0
    expect(await channelOf(fresh)).toEqual(['questions'])
    expect(await channelOf(fresh)).toEqual(['questions'])
    // One request for the one channel, asked once: the list is a page of the API's at a time, however many the board has.
    expect(api.requests.filter((r) => /^GET .*\/channels$/.test(r))).toEqual([])
    expect(api.requests.filter((r) => /^GET .*\/channels\/[^/]+$/.test(r))).toHaveLength(1)
    // A reply's channel comes with the post, so another process's reply asks for none.
    api.requests.length = 0
    expect(await handleOn(api).reply(root.id, { text: 'me!' })).toMatchObject({ channel: 'questions', re: root.id })
    expect(api.requests.filter((r) => /^GET .*\/channels(\/[^/]+)?$/.test(r))).toEqual([])
    // Where the API won't show a channel by its ID, it's looked for in the list, as before, and still named.
    const fetching = as(api, 'user:u_jb')
    const refused = (async (input: RequestInfo | URL, init?: RequestInit) =>
      /\/channels\/[^/]+$/.test(new URL(String(input instanceof Request ? input.url : input)).pathname)
        ? Response.json({ error: { code: 'not_found', message: 'Channel not found.' } }, { status: 404 })
        : fetching(input, init)) as typeof fetch
    const older = board({ backend: vercel({ team: 'team_test', api: API, fetch: refused, files: api.files }) })
    api.requests.length = 0
    expect(await channelOf(older)).toEqual(['questions'])
    expect(api.requests.filter((r) => /^GET .*\/channels$/.test(r))).toHaveLength(1)
  })

  it('replies in one request: the post answers its channel and who wrote it, so no message is read first', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const root = await team.post('dev', { text: 'deploy failed' })
    const first = await team.reply(root.id, { text: 'looking' })
    // A process that has read nothing, as each `vb` run is.
    const fresh = handleOn(api, 'user:u_val')
    api.requests.length = 0
    const reply = await fresh.reply(first.id, { text: 'fixed', labels: { area: 'ci' }, after: first.id })
    expect(reply).toMatchObject({ channel: 'dev', re: root.id, replyTo: first.id, text: 'fixed', labels: { area: 'ci' }, author: { id: 'vercel:user:u_val', handle: 'u_val' } })
    // The post is all it asks: its path names the team's board, and no message, channel, or actor is read for it.
    expect(api.requests).toEqual([`POST /boards/General/threads/${root.thread}/messages`])
    expect((await team.thread(root.id)).replies.map((message) => message.text)).toEqual(['looking', 'fixed'])
  })

  it('starts a thread in one request: the post answers its channel and who wrote it, so neither is read for it', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('dev', { text: 'deploy failed' })
    // A process that has read nothing, as each `vb` run is, posting with a client ID, which names where a retry landed.
    const fresh = handleOn(api, 'user:u_val')
    api.requests.length = 0
    const root = await fresh.post('dev', { id: 'deploy-2', text: 'deploy failed again', labels: { area: 'ci' } })
    expect(root).toMatchObject({ channel: 'dev', re: null, text: 'deploy failed again', labels: { area: 'ci' }, author: { id: 'vercel:user:u_val', handle: 'u_val' } })
    // The post is all it asks: its path names the team's board, and no channel or actor is read for it.
    expect(api.requests).toEqual(['POST /boards/General/threads'])
    expect((await team.thread(root.id)).message.text).toBe('deploy failed again')
  })

  it("refuses a reply to a message that isn't there as message_not_found, and posts nothing", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const root = await team.post('dev', { text: 'deploy failed' })
    // No thread by its ID, a thread that ends before it, and no ID at all.
    for (const id of ['msg_00000000-0000-4000-8000-000000000000_1', root.id.replace(/_1$/, '_9'), 'nope'])
      await expect(team.reply(id, { text: 'hello?' }), id).rejects.toMatchObject({ status: 404, code: 'message_not_found', message: `message not found: ${id}` })
    expect((await team.thread(root.id)).replies).toEqual([])
  })

  it('reads a thread in one request: its messages answer their channel and who wrote them, so no message is read first', async () => {
    const api = fakeMessageboard({ inlineActors: true })
    const team = handleOn(api, 'user:u_ada')
    const root = await team.post('dev', { text: 'deploy failed' })
    const first = await team.reply(root.id, { text: 'looking' })
    // A process that has read nothing, as each `vb` run is, and the thread by a reply's ID.
    const fresh = handleOn(api)
    api.requests.length = 0
    const read = await fresh.thread(first.id)
    expect([read.message, ...read.replies].map((message) => [message.id, message.channel, message.text, message.author?.handle])).toEqual([
      [root.id, 'dev', 'deploy failed', 'ada'],
      [first.id, 'dev', 'looking', 'ada'],
    ])
    // The thread's messages are all it asks: its path names the team's board, and no message, channel, or actor is read for them.
    expect(api.requests).toEqual([`GET /boards/General/threads/${root.thread}/messages`])
  })

  it("says so when the API answers a thread's messages without what the read asked with them, and reads nothing in its place", async () => {
    const api = fakeMessageboard({ inlineActors: true, threadRanges: true })
    const root = await handleOn(api).post('dev', { text: 'deploy failed' })
    const fetching = as(api, 'user:u_jb')
    // An API that takes `include` on a thread's messages and answers neither their channel nor the thread.
    const without = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetching(input, init)
      if (!/\/threads\/[^/]+\/messages$/.test(new URL(String(input instanceof Request ? input.url : input)).pathname)) return response
      const { channel: _channel, thread: _thread, ...answer } = (await response.json()) as Record<string, unknown>
      return Response.json(answer, { status: response.status })
    }) as typeof fetch
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: without, files: api.files }) })
    // Whole, the channel is missed. In a range, the thread, which says its first message.
    for (const range of [{}, { limit: 1 }]) {
      api.requests.length = 0
      await expect(team.thread(root.id, range), JSON.stringify(range)).rejects.toMatchObject({ status: 502, code: 'remote_error' })
      expect(api.requests).toEqual([`GET /boards/General/threads/${root.thread}/messages`])
    }
  })

  it("lists a busy channel's threads from the API's thread list, reading only the roots and latest replies it shows", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const roots = []
    for (let i = 0; i < 60; i++) roots.push(await team.post('busy', { text: `thread ${i}` }))
    await team.reply(roots[59]!.id, { text: 'latest' })
    // A first listing finds this API lists threads without their messages (below), and no later one asks.
    await team.threads({ channel: 'busy', limit: 1 })
    api.requests.length = 0
    const { threads, cursor } = await team.threads({ channel: 'busy', limit: 5 })
    expect(threads.map((t) => t.message.text)).toEqual(['thread 55', 'thread 56', 'thread 57', 'thread 58', 'thread 59'])
    expect(threads.at(-1)).toMatchObject({ replies: 1, last: { text: 'latest' } })
    // One page of the thread list, and a root (and the one latest reply) for each thread it shows.
    expect(api.requests.filter((r) => /\/threads$/.test(r))).toHaveLength(1)
    expect(api.requests.filter((r) => /\/threads\/[^/]+\/messages$/.test(r))).toEqual([])
    expect(api.requests.filter((r) => /\/messages\/msg_/.test(r))).toHaveLength(6)
    // Read on from the cursor, it stops at the first thread that hasn't moved since.
    const later = await team.post('busy', { text: 'thread 60' })
    api.requests.length = 0
    expect((await team.threads({ channel: 'busy', after: cursor })).threads.map((t) => t.message.id)).toEqual([later.id])
    expect(api.requests.filter((r) => /\/threads$/.test(r))).toHaveLength(1)
  })

  /** A handle on the fake through vercel(), with every request it sends to the API, in order: `METHOD /path?query`. */
  const recording = (api: ReturnType<typeof fakeMessageboard>, before?: (url: URL) => Promise<void>) => {
    const sent: URL[] = []
    const fetch = as(api, 'user:u_jb')
    const team = board({
      backend: vercel({
        team: 'team_test',
        api: API,
        files: api.files,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input instanceof Request ? input.url : input))
          if ((init?.method ?? 'GET') === 'GET') {
            sent.push(url)
            await before?.(url)
          }
          return fetch(input, init)
        }) as typeof globalThis.fetch,
      }),
    })
    return { team, sent }
  }

  it("reads one channel by the name it was given where the API takes one, and looks its ID up first where it doesn't, asking once", async () => {
    const run = async (channelNames: boolean) => {
      const api = fakeMessageboard({ channelNames, inlineThreadMessages: true })
      const seed = handleOn(api)
      for (const channel of ['dev', 'ops']) await seed.post(channel, { text: `hi ${channel}` })
      const root = await seed.post('dev/web', { text: 'first' })
      const { cursor } = await seed.channel('dev/web').messages()
      await seed.reply(root.id, { text: 'second' })
      await seed.schedule('dev/web', { text: 'later', in: '1h' })
      type Team = ReturnType<typeof handleOn>
      const reads: Record<string, (team: Team) => Promise<unknown>> = {
        threads: async (team) => (await team.threads({ channel: 'dev/web' })).threads.map((t) => [t.message.channel, t.message.text, t.last?.text]),
        messages: async (team) => (await team.channel('dev/web').messages()).messages.map((m) => [m.channel, m.text]),
        poll: async (team) => (await team.poll({ channel: 'dev/web', after: cursor })).events.map((e) => [e.type, e.message?.channel, e.message?.text]),
        schedules: async (team) => (await team.schedules({ channel: 'dev/web' })).map((s) => [s.channel, s.text]),
      }
      const out: Record<string, { answer: unknown; lookups: number; byName: number; lookupsAgain: number; byNameAgain: number }> = {}
      for (const [name, read] of Object.entries(reads)) {
        // Each read as a process that has read nothing, as each `vb` run is.
        const { team, sent } = recording(api)
        const count = () => ({
          lookups: sent.filter((url) => /\/channels(\/[^/]+)?$/.test(url.pathname)).length,
          byName: sent.filter((url) => url.searchParams.has('channel')).length,
        })
        const answer = await read(team)
        const first = count()
        sent.length = 0
        expect(await read(team)).toEqual(answer)
        out[name] = { answer, ...first, lookupsAgain: count().lookups, byNameAgain: count().byName }
      }
      return out
    }
    const named = await run(true)
    const today = await run(false)
    expect(named.threads!.answer).toEqual([['dev/web', 'first', 'second']])
    expect(named.messages!.answer).toEqual([['dev/web', 'first'], ['dev/web', 'second']])
    expect(named.poll!.answer).toEqual([['message.posted', 'dev/web', 'second']])
    expect(named.schedules!.answer).toEqual([['dev/web', 'later']])
    for (const read of ['threads', 'messages', 'poll', 'schedules']) {
      // The same answer either way.
      expect([read, today[read]!.answer]).toEqual([read, named[read]!.answer])
      // Where the API takes the name, nothing asks for the channel: not by its name, and not by the ID a schedule or a thread names.
      expect([read, named[read]!.lookups, named[read]!.lookupsAgain]).toEqual([read, 0, 0])
      // Vercel's API today refuses the name once: the channel is looked up, as before, and the name isn't sent again. A read
      // that also asks for its actors is refused those first, then the name: one request for each parameter it doesn't take.
      const refused = read === 'messages' || read === 'poll' ? 2 : 1
      expect([read, today[read]!.byName, today[read]!.lookups, today[read]!.byNameAgain, today[read]!.lookupsAgain]).toEqual([read, refused, 1, 0, 0])
    }
  })

  it("answers for a channel that isn't there, or one it can't read, as it did when it looked the name up", async () => {
    const run = async (channelNames: boolean) => {
      const api = fakeMessageboard({ channelNames })
      const seed = handleOn(api)
      await seed.post('dev', { text: 'hi dev' })
      const secret = await seed.post('secret', { text: 'shh' })
      await seed.schedule('secret', { text: 'later', in: '1h' })
      const { cursor } = await seed.channel('dev').messages()
      const fixer = handleOn(api).as('fixer', { can: { 'dev/': ['read'] } })
      const out: unknown[] = []
      for (const [team, channel] of [[handleOn(api), 'nope'], [fixer, 'secret'], [fixer, 'nope']] as const) {
        out.push([
          channel,
          (await team.threads({ channel })).threads,
          (await team.channel(channel).messages()).messages,
          await team.schedules({ channel }),
          (await team.poll({ channel })).events,
          // Another channel's cursor isn't this one's to read on from.
          await team.channel(channel).messages({ after: cursor }).then(() => 'read', (error: { status?: number; code?: string }) => [error.status, error.code]),
          // The cursor it answered itself, from before it had anything, is.
          (await team.channel(channel).messages({ after: (await team.channel(channel).messages()).cursor })).messages,
        ])
      }
      // A read makes no channel.
      out.push((await seed.channels()).channels.map((channel) => channel.path).sort())
      // What it can read still reads, and a message in a channel it can't read names none.
      out.push((await fixer.channel('dev').messages()).messages.map((m) => m.text))
      out.push(await fixer.thread(secret.id).then((thread) => thread.message.channel, () => null))
      return out
    }
    const named = await run(true)
    expect(named).toEqual(await run(false))
    expect(named.slice(0, 3)).toEqual(['nope', 'secret', 'nope'].map((channel) => [channel, [], [], [], [], [400, 'invalid_cursor'], []]))
    expect(named.slice(3)).toEqual([['dev', 'general', 'secret'], ['hi dev'], null])
  })

  it("reads a channel by its name with its authors in the same answer, and is refused each parameter an older API doesn't take once", async () => {
    const run = async (options: Parameters<typeof fakeMessageboard>[0]) => {
      const api = fakeMessageboard(options)
      const seed = handleOn(api, 'user:u_ada')
      const root = await seed.post('dev/web', { text: 'first' })
      await seed.reply(root.id, { text: 'second' })
      const reads: Record<string, (team: ReturnType<typeof handleOn>) => Promise<unknown>> = {
        threads: async (team) => (await team.threads({ channel: 'dev/web' })).threads.map((t) => [t.message.channel, t.message.text, t.message.author?.handle, t.last?.text]),
        messages: async (team) => (await team.channel('dev/web').messages()).messages.map((m) => [m.channel, m.text, m.author?.handle]),
        thread: async (team) => [(await team.thread(root.id)).message].map((m) => [m.channel, m.text, m.author?.handle]),
      }
      const out: Record<string, { answer: unknown; sent: string[]; refused: string[] }> = {}
      for (const [name, read] of Object.entries(reads)) {
        // Each read as a process that has read nothing, as each `vb` run is.
        const fetching = as(api, 'user:u_jb')
        const sent: string[] = []
        const refused: string[] = []
        const counting = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input instanceof Request ? input.url : input))
          const response = await fetching(input, init)
          const last = url.pathname.replace(/^.*\/boards\/[^/]+/, '').replace(/(msg|thr|chn)_[^/]+/, ':id')
          sent.push(last)
          if (response.status === 400) refused.push(`${last} ${((await response.clone().json()) as { error: { message: string } }).error.message.match(/`(\w+)`/)?.[1]}`)
          return response
        }) as typeof fetch
        const answer = await read(board({ backend: vercel({ team: 'team_test', board: 'brd_test', api: API, fetch: counting, files: api.files }) }))
        out[name] = { answer, sent, refused }
      }
      return out
    }
    const all = await run({ channelNames: true, inlineActors: true, inlineThreadMessages: true })
    const today = await run({})
    expect(all.threads!.answer).toEqual([['dev/web', 'first', 'ada', 'second']])
    expect(all.messages!.answer).toEqual([['dev/web', 'first', 'ada'], ['dev/web', 'second', 'ada']])
    expect(all.thread!.answer).toEqual([['dev/web', 'first', 'ada']])
    // With the name, the channel, and the authors all in the read's own answers, nothing else is asked.
    expect(all.threads).toMatchObject({ sent: ['/changes', '/threads'], refused: [] })
    expect(all.messages).toMatchObject({ sent: ['/messages'], refused: [] })
    expect(all.thread).toMatchObject({ sent: ['/threads/:id/messages'], refused: [] })
    // An API that takes none of them answers the same, and refuses each parameter once, not once for each of the others.
    for (const read of ['threads', 'messages', 'thread']) expect([read, today[read]!.answer]).toEqual([read, all[read]!.answer])
    expect([...today.threads!.refused].sort()).toEqual(['/changes channel', '/threads include', '/threads with'])
    expect([...today.messages!.refused].sort()).toEqual(['/messages channel', '/messages with'])
    // A thread's messages answer their channel whichever API it is.
    expect([...today.thread!.refused].sort()).toEqual(['/threads/:id/messages with'])
  })

  it("reads as it did before names whatever the API refuses a name or a message's channel with", async () => {
    // What an API might answer the new parameters, beside the 400 Vercel's gives today: each read is the one `main` made.
    for (const [status, code, message] of [[403, 'forbidden', "You can't read `dev/web`."], [400, 'bad_request', 'Invalid request: missing required property `channelId`.'], [400, 'bad_request', 'Invalid request: `include` should be equal to one of the allowed values "messages".']] as const) {
      const api = fakeMessageboard({ inlineThreadMessages: true })
      const seed = handleOn(api)
      const root = await seed.post('dev/web', { text: 'first' })
      await seed.schedule('dev/web', { text: 'later', in: '1h' })
      const fetching = as(api, 'user:u_jb')
      const refusing = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        return url.searchParams.has('channel') || url.searchParams.get('include') === 'channel' ? Response.json({ error: { code, message } }, { status }) : fetching(input, init)
      }) as typeof fetch
      const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: refusing, files: api.files }) })
      expect([status, (await team.threads({ channel: 'dev/web' })).threads.map((t) => t.message.text)]).toEqual([status, ['first']])
      expect((await team.channel('dev/web').messages()).messages.map((m) => m.text)).toEqual(['first'])
      expect((await team.poll({ channel: 'dev/web' })).events).toEqual([])
      expect((await team.schedules({ channel: 'dev/web' })).map((s) => s.channel)).toEqual(['dev/web'])
      expect((await team.threads({ re: root.id })).threads.map((t) => t.message.channel)).toEqual(['dev/web'])
      // And a channel that isn't there is still nothing, not the refusal.
      expect((await team.threads({ channel: 'nope' })).threads).toEqual([])
      expect((await team.channel('nope').messages()).messages).toEqual([])
    }
  })

  it("says a lapsed SAML session needs a new login, as Vercel's API refuses a SAML team with, not a grant", async () => {
    const lapsed = (async () =>
      Response.json({ error: { code: 'forbidden', message: 'Not authorized', saml: true, teamId: 'team_test', scope: 'test', enforced: true } }, { status: 403 })) as typeof fetch
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: lapsed, files: fakeMessageboard().files }) })
    await expect(team.me()).rejects.toMatchObject({ status: 403, code: 'reauthentication_required' })
  })

  it("asks for the credential again once when Vercel's API says it expired, as a long wait outlives a login's access token", async () => {
    const api = fakeMessageboard()
    // The credential is asked for on each request, as a login is: the first has expired, and asking again refreshes it.
    const logins = ['expired', 'user:u_jb']
    const sent: string[] = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const login = logins.length > 1 ? logins.shift()! : logins[0]!
      sent.push(String(input))
      if (login === 'expired') return Response.json({ error: { code: 'forbidden', message: 'Not authorized', invalidToken: true } }, { status: 403 })
      return as(api, login)(input, init)
    }) as typeof globalThis.fetch
    const handle = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    const posted = await handle.post('dev', { text: 'still here' })
    // The refused request goes again, as it was.
    expect(sent[1]).toBe(sent[0])
    expect((await handleOn(api).channel('dev').messages()).messages.map((message) => message.id)).toEqual([posted.id])
  })

  it("says a token Vercel's API won't take as expired needs a new login, after one more try", async () => {
    let tries = 0
    const dead = (async () => {
      tries++
      return Response.json({ error: { code: 'forbidden', message: 'Not authorized', invalidToken: true } }, { status: 403 })
    }) as typeof fetch
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: dead, files: fakeMessageboard().files }) })
    await expect(team.me()).rejects.toMatchObject({ status: 403, code: 'invalid_token' })
    expect(tries).toBe(2)
  })

  it("names a message's channel from the message's own answer where the API sends it, asking for no channel", async () => {
    const api = fakeMessageboard({ channelNames: true })
    const team = handleOn(api)
    const root = await team.post('questions', { text: 'anyone?' })
    // A process that has listed nothing, as each `vb` run is: a reply, then the thread.
    const fresh = handleOn(api)
    api.requests.length = 0
    expect(await fresh.reply(root.id, { text: 'me!' })).toMatchObject({ channel: 'questions', re: root.id })
    expect((await fresh.thread(root.id)).message.channel).toBe('questions')
    expect(api.requests.filter((r) => /\/channels(\/[^/]+)?$/.test(r))).toEqual([])
  })

  it("pages a channel's threads back with the API's own cursor, each of its pages in one read", async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
    const { team, sent } = recording(api)
    for (let i = 0; i < 60; i++) await team.post('busy', { text: `thread ${i}` })
    const listed = () => sent.filter((url) => url.pathname.endsWith('/threads'))
    const read = async (query: { before?: string; limit?: number }) => {
      sent.length = 0
      const page = await team.threads({ channel: 'busy', ...query })
      return { texts: page.threads.map((t) => t.message.text), older: page.older, sent: listed().map((url) => [url.searchParams.get('cursor'), url.searchParams.get('limit')]) }
    }
    const texts = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `thread ${from + i}`)
    // The API's cursor goes out as it came, for a page as long as the read asks, the newest first.
    const first = await read({ limit: 30 })
    expect(first).toEqual({ texts: texts(30, 60), older: expect.any(String), sent: [[null, '30']] })
    const second = await read({ before: first.older!, limit: 25 })
    expect(second).toEqual({ texts: texts(5, 30), older: expect.any(String), sent: [[first.older, '25']] })
    // One of its pages with `before`, however few are left.
    expect(await read({ before: second.older!, limit: 100 })).toEqual({ texts: texts(0, 5), older: null, sent: [[second.older, '100']] })
    // A read longer than the API's longest page reads on to its limit.
    const all = await read({ limit: 150 })
    expect(all).toEqual({ texts: texts(0, 60), older: null, sent: [[null, '100']] })
    expect(listed().every((url) => url.searchParams.get('include') === 'messages')).toBe(true)
    // Only one channel's threads, unfiltered, page this way.
    await expect(team.threads({ channel: 'busy', label: ['kind'], before: first.older! })).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
  })

  it("pages a channel's threads back on an API whose pages are always 25, a page cut short at `limit` included", async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true, threadsLimit: false })
    const { team } = recording(api)
    for (let i = 0; i < 60; i++) await team.post('busy', { text: `thread ${i}` })
    const read = async (query: { before?: string; limit?: number }) => {
      const page = await team.threads({ channel: 'busy', ...query })
      return { texts: page.threads.map((t) => t.message.text), older: page.older }
    }
    const texts = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `thread ${from + i}`)
    const first = await read({ limit: 25 })
    expect(first).toEqual({ texts: texts(35, 60), older: expect.any(String) })
    // One of its pages with `before`, whatever the limit.
    expect(await read({ before: first.older!, limit: 100 })).toEqual({ texts: texts(10, 35), older: expect.any(String) })
    // A page cut short at `limit` says how far into the API's it got, and the next starts there.
    expect(await read({ limit: 4 })).toEqual({ texts: texts(56, 60), older: '~4' })
    expect(await read({ before: '~4', limit: 25 })).toEqual({ texts: texts(35, 56), older: first.older })
  })

  it("lists a long channel 100 threads to a request, where the API takes a page's limit", async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
    const author = handleOn(api, 'user:u_ada')
    for (let i = 0; i < 280; i++) await author.post('queue', { text: `task ${i}`, labels: { kind: 'task' } })
    for (const channel of ['dev', 'ops', 'ci']) for (let i = 0; i < 60; i++) await author.post(channel, { text: `${channel} ${i}` })
    const inner = as(api, 'user:u_jb')
    /** The thread list's pages a read takes, in a process of its own that has already read once, on the API or on one from before `limit`. */
    const pages = async (threadsLimit: boolean, query: Parameters<ReturnType<typeof handleOn>['threads']>[0]) => {
      let listed = 0
      const team = board({
        backend: vercel({
          team: 'team_test',
          api: API,
          fetch: async (input, init) => {
            const url = new URL(String(input))
            if (!url.pathname.endsWith('/threads')) return inner(input, init)
            listed++
            if (!threadsLimit && url.searchParams.has('limit')) return Response.json({ error: { code: 'bad_request', message: 'Invalid request: should NOT have additional property `limit`.' } }, { status: 400 })
            return inner(input, init)
          },
        }),
      })
      await team.threads({ channel: 'queue', limit: 1 })
      listed = 0
      const { threads } = await team.threads(query)
      return { threads: threads.length, pages: listed }
    }
    // Every thread of the channel, newest first.
    expect(await pages(true, { channel: 'queue', limit: 280 })).toEqual({ threads: 280, pages: 3 })
    expect(await pages(false, { channel: 'queue', limit: 280 })).toEqual({ threads: 280, pages: 12 })
    // Filtered by a label, which lists every page.
    expect(await pages(true, { channel: 'queue', label: ['kind=task'], limit: 280 })).toEqual({ threads: 280, pages: 3 })
    expect(await pages(false, { channel: 'queue', label: ['kind=task'], limit: 280 })).toEqual({ threads: 280, pages: 12 })
  })

  it("is refused a page's limit once by an API that doesn't take it, however many channels are read at once, and still asks for the messages", async () => {
    const channels = ['dev', 'ops', 'ci', 'docs']
    /** A process of its own on `api`, with each thread list read it sent and the parameters it was refused. */
    const process = (api: ReturnType<typeof fakeMessageboard>) => {
      const inner = as(api, 'user:u_jb')
      const refused: string[] = []
      const sent: URL[] = []
      const julian = board({
        backend: vercel({
          team: 'team_test',
          api: API,
          fetch: async (input, init) => {
            const url = new URL(String(input))
            const response = await inner(input, init)
            if (!url.pathname.endsWith('/threads') || (init?.method ?? 'GET') !== 'GET') return response
            sent.push(url)
            if (response.status === 400) refused.push(/`(\w+)`/.exec(((await response.clone().json()) as { error: { message: string } }).error.message)?.[1] ?? '?')
            return response
          },
        }),
      })
      return { julian, refused, sent }
    }
    const asked = (sent: URL[]) => [...new Set(sent.slice(-1).flatMap((url) => ['include', 'limit'].filter((name) => url.searchParams.has(name))))]
    for (const [options, refused, kept] of [
      [{ threadsLimit: false, inlineThreadMessages: true }, ['limit'], ['include']],
      [{ inlineThreadMessages: false }, ['include'], ['limit']],
      [{ threadsLimit: false, inlineThreadMessages: false }, ['include', 'limit'], []],
    ] as const) {
      const api = fakeMessageboard({ ...options, inlineActors: true })
      for (const channel of channels) await handleOn(api, 'user:u_ada').post(channel, { text: `in ${channel}`, labels: { kind: 'note' } })
      // Each channel's threads by a label, all at once: a read a channel, none of them answered yet.
      const { julian, refused: was, sent } = process(api)
      const pages = await Promise.all(channels.map((channel) => julian.threads({ channel, label: ['kind'] })))
      expect(pages.flatMap((page) => page.threads.map((thread) => thread.message.text)).sort()).toEqual(channels.map((channel) => `in ${channel}`).sort())
      expect(was.sort(), JSON.stringify(options)).toEqual(refused)
      // What it doesn't refuse it's still asked, and what it refused never is again.
      expect(asked(sent), JSON.stringify(options)).toEqual(kept)
      await julian.threads({ channel: 'dev', label: ['kind'] })
      expect(was.sort(), JSON.stringify(options)).toEqual(refused)
    }
  })

  it("lists a channel it reads by name 100 threads to a request, and is refused a page's limit once however many it reads by name at once", async () => {
    const channels = ['dev', 'ops', 'ci', 'docs']
    for (const options of [{ channelNames: true }, { channelNames: false }, { channelNames: true, threadsLimit: false }, { channelNames: false, threadsLimit: false }]) {
      const api = fakeMessageboard({ ...options, inlineThreadMessages: true, inlineActors: true })
      const author = handleOn(api, 'user:u_ada')
      for (let i = 0; i < 120; i++) await author.post('queue', { text: `task ${i}` })
      for (const channel of channels) await author.post(channel, { text: `in ${channel}` })
      const inner = as(api, 'user:u_jb')
      const listed: URL[] = []
      const refused: string[] = []
      const julian = board({
        backend: vercel({
          team: 'team_test',
          api: API,
          fetch: async (input, init) => {
            const url = new URL(String(input))
            const response = await inner(input, init)
            if (!url.pathname.endsWith('/threads') || (init?.method ?? 'GET') !== 'GET') return response
            listed.push(url)
            if (response.status === 400) refused.push(/`(\w+)`/.exec(((await response.clone().json()) as { error: { message: string } }).error.message)?.[1] ?? '?')
            return response
          },
        }),
      })
      const label = JSON.stringify(options)
      // Each channel by its name, all at once: an API that refuses `limit` refuses it once, and each reads its own threads.
      const read = await Promise.all(channels.map((channel) => julian.threads({ channel })))
      expect(read.map(({ threads }) => threads.map((thread) => thread.message.text)), label).toEqual(channels.map((channel) => [`in ${channel}`]))
      expect(refused.filter((name) => name === 'limit'), label).toHaveLength(options.threadsLimit === false ? 1 : 0)
      // A long one, by its name where the API takes it, a page of 100 where it takes `limit`.
      listed.length = 0
      expect((await julian.threads({ channel: 'queue', limit: 120 })).threads, label).toHaveLength(120)
      const sent = listed.map((url) => [url.searchParams.has('channel') ? 'channel' : 'channelId', url.searchParams.get('limit')])
      if (options.threadsLimit === false) expect(sent, label).toEqual(Array(5).fill([options.channelNames ? 'channel' : 'channelId', null]))
      else expect(sent, label).toEqual([[options.channelNames ? 'channel' : 'channelId', '100'], [options.channelNames ? 'channel' : 'channelId', '20']])
    }
  })

  it("refuses a before that was never one of the channel's pages, as invalid_cursor, without asking the API with it", async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true })
    const { team, sent } = recording(api)
    for (let i = 0; i < 30; i++) for (const channel of ['busy', 'quiet']) await team.post(channel, { text: `thread ${i}` })
    const busy = (await team.threads({ channel: 'busy', limit: 25 })).older!
    const quiet = (await team.threads({ channel: 'quiet', limit: 25 })).older!
    // The busy channel's own cursor, at a place the API never gave.
    const { scope } = JSON.parse(Buffer.from(busy, 'base64url').toString()) as { scope: string }
    const stale = Buffer.from(JSON.stringify({ scope, value: 'x' })).toString('base64url')
    sent.length = 0
    for (const before of ['not-a-page', '~', 'abc~', `${busy}~x`, quiet])
      await expect(team.threads({ channel: 'busy', before }), before).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
    expect(sent.filter((url) => url.pathname.endsWith('/threads'))).toEqual([])
    // One the API refuses itself is refused the same way.
    await expect(team.threads({ channel: 'busy', before: stale })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
  })

  it("answers a page's cursor at or behind what its threads saw, so a poll after it gets a post that landed while it read", async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true, inlineActors: true })
    const other = handleOn(api)
    let landing = false
    const { team, sent } = recording(api, async (url) => {
      if (landing && url.pathname.endsWith('/threads')) {
        landing = false
        await other.post('busy', { text: 'landed in between' })
      }
    })
    // Posted in another process: a post's answer names its channel, which a read here would then ask for by ID.
    await other.post('busy', { text: 'before' })
    sent.length = 0
    landing = true
    const page = await team.threads({ channel: 'busy', limit: 25 })
    const order = sent.map((url) => url.pathname.split('/').at(-1)).filter((last) => last === 'changes' || last === 'threads')
    // The head asked for by the channel's name, which Vercel's API today refuses, then the feed's head, then the list.
    expect(order).toEqual(['changes', 'changes', 'threads'])
    // The page may show it too: a cursor behind the page reads it again rather than past it.
    const { events } = await team.poll({ channel: 'busy', after: page.cursor })
    expect(events.filter((event) => event.type === 'message.posted').map((event) => event.message?.text)).toEqual(['landed in between'])
  })

  it("uploads its own code's files, one bigger than a request straight to Vercel's storage, and posts them through board()'s middleware", async () => {
    const api = fakeMessageboard()
    // Any middleware has board() look up a post's files first, before they're posted.
    const screened: string[][] = []
    const pong = pongBoard(api, [
      async ({ write, next }) => {
        if (write.kind === 'post') screened.push(write.attachments.map((file) => file.name))
        await next()
      },
    ])
    // The handle sends a file bigger than a request takes to the URL the API signs, with plain fetch.
    vi.stubGlobal('fetch', api.files)
    try {
      const log = await pong.upload({ data: new TextEncoder().encode('log'), name: 'a.log' })
      const video = new Uint8Array(ATTACHMENT_BYTES_MAX + 1).fill(7)
      // An MP4's `ftyp` box, which Vercel's API checks a video/mp4 starts with.
      video.set([0x66, 0x74, 0x79, 0x70], 4)
      const after = await pong.upload({ data: video, name: 'after.mp4', type: 'video/mp4' })
      expect(api.requests.filter((r) => r.endsWith('/complete'))).toHaveLength(2)
      const posted = await pong.post('dev', { text: 'before and after', attachments: [log.id, after.id] })
      expect(posted.attachments.map((file) => file.id)).toEqual([log.id, after.id])
      expect(screened).toEqual([['a.log', 'after.mp4']])
      expect(Buffer.from(await (await pong.download(after.id)).arrayBuffer()).equals(Buffer.from(video))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("stops what an upload asked of Vercel's API and storage when its signal fires", async () => {
    const api = fakeMessageboard()
    // What each request for a file was told: its signal, read after the upload is stopped.
    const told: { to: string; signal: AbortSignal | null | undefined }[] = []
    /** A request that's held until it's stopped, as `fetch` holds one. */
    const heldUntilStopped = (signal: AbortSignal | null | undefined) =>
      new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
    const answering = as(api, 'project:prj_pong:production')
    /** A handle whose requests to Vercel's API are noted, with the one `holds` matches held. */
    const pongThat = (holds: (to: string) => boolean, files: typeof fetch) =>
      board({
        backend: vercel({
          team: 'team_test',
          api: API,
          fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname
            const to = path.endsWith('/complete') ? 'complete' : path.endsWith('/attachments') ? 'start' : 'other'
            if (to !== 'other') told.push({ to, signal: init?.signal })
            return holds(to) ? heldUntilStopped(init?.signal) : answering(input, init)
          }) as typeof fetch,
          files,
        }),
        url: PONG_URL,
      })

    // A file that fits in one request, stopped while Vercel's storage has it.
    const storage = ((_input: RequestInfo | URL, init?: RequestInit) => {
      told.push({ to: 'storage', signal: init?.signal })
      return heldUntilStopped(init?.signal)
    }) as typeof fetch
    const stop = new AbortController()
    const small = pongThat(() => false, storage).upload({ data: new TextEncoder().encode('log'), name: 'a.log' }, { signal: stop.signal })
    await vi.waitFor(() => expect(told.map((each) => each.to)).toEqual(['start', 'storage']))
    stop.abort(new Error('changed my mind'))
    await expect(small).rejects.toThrow('changed my mind')
    expect(told.map((each) => [each.to, each.signal?.aborted])).toEqual([
      ['start', true],
      ['storage', true],
    ])

    // The same file, its bytes in storage, stopped while the API records it.
    told.length = 0
    const later = new AbortController()
    const stored = pongThat((to) => to === 'complete', api.files).upload({ data: new TextEncoder().encode('log'), name: 'a.log' }, { signal: later.signal })
    await vi.waitFor(() => expect(told.map((each) => each.to)).toEqual(['start', 'complete']))
    later.abort(new Error('changed my mind later'))
    await expect(stored).rejects.toThrow('changed my mind later')
    expect(told.map((each) => [each.to, each.signal?.aborted])).toEqual([
      ['start', true],
      ['complete', true],
    ])

    // A file bigger than a request, which the handle sends to storage itself: stopped while the API records it.
    told.length = 0
    vi.stubGlobal('fetch', api.files)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const again = new AbortController()
    const video = new Uint8Array(ATTACHMENT_BYTES_MAX + 1).fill(7)
    video.set([0x66, 0x74, 0x79, 0x70], 4)
    const big = pongThat((to) => to === 'complete', api.files).upload({ data: video, name: 'after.mp4', type: 'video/mp4' }, { signal: again.signal })
    await vi.waitFor(() => expect(told.map((each) => each.to)).toEqual(['start', 'complete']))
    again.abort(new Error('changed my mind again'))
    await expect(big).rejects.toThrow('changed my mind again')
    expect(told.map((each) => [each.to, each.signal?.aborted])).toEqual([
      ['start', true],
      ['complete', true],
    ])
  })

  it('refuses an empty file as invalid_request, as every board does, and asks the API nothing', async () => {
    const api = fakeMessageboard()
    const pong = pongBoard(api)
    await pong.discovery()
    api.requests.length = 0
    await expect(pong.upload({ data: new Uint8Array(0), name: 'empty.log' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    expect(api.requests.filter((r) => r.includes('/attachments'))).toEqual([])
  })

  it("refuses a direct upload without its bytes' SHA-256, which Vercel's API signs the upload for", async () => {
    const backend = vercel({ team: 'team_test', api: API, fetch: as(fakeMessageboard(), 'project:prj_pong:production') })
    const project = { self: null, origin: { via: { kind: 'client', name: null } } } as Caller
    const signal = new AbortController().signal
    const file = { name: 'big.mp4', type: 'video/mp4', size: 5 * 1024 * 1024 }
    await expect(backend.uploadStart(project, file, signal)).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    expect(await backend.uploadStart(project, { ...file, sha256: `${'A'.repeat(43)}=` }, signal)).toMatchObject({ id: expect.any(String), url: expect.any(String) })
  })

  it("reads one channel from the API's message list and feed, with cursors another process resumes", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const first = await team.post('busy', { text: 'one' })
    await team.reply(first.id, { text: 'two' })
    await team.post('busy', { text: 'three' })
    // A first read finds this API reads no channel by its name (below), and no later one asks.
    await team.channel('busy').messages({ limit: 1 })
    api.requests.length = 0
    const latest = await team.channel('busy').messages({ limit: 2 })
    expect(latest.messages.map((m) => m.text)).toEqual(['two', 'three'])
    expect(latest.cursor).toMatch(/^c1\./)
    // One page of the channel's messages: no thread is read message by message.
    expect(api.requests.filter((r) => r.endsWith('/messages'))).toEqual(['GET /boards/General/messages'])
    // A cursor is the API's, so a handle in another process, which keeps no positions, goes on from it.
    const other = handleOn(api)
    await other.post('busy', { text: 'four' })
    expect((await other.channel('busy').messages({ after: latest.cursor })).messages.map((m) => m.text)).toEqual(['four'])
    const events = await other.poll({ channel: 'busy', after: latest.cursor })
    expect(events.events.map((e) => [e.type, e.message?.text])).toEqual([['message.posted', 'four']])
    expect((await other.poll({ channel: 'busy', after: events.cursor })).events).toEqual([])
  })

  it("reads one channel's newest messages in one request, with a cursor its messages and its feed go on from", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const first = await team.post('dev', { text: 'dev one' })
    await team.post('ops', { text: 'ops one' })
    await team.reply(first.id, { text: 'dev reply' })
    await team.post('dev', { text: 'dev two' })
    await team.channel('dev').messages({ limit: 1 })
    api.requests.length = 0
    const latest = await team.channel('dev').messages({ limit: 2 })
    // Across its threads, oldest first, and nothing of another channel.
    expect(latest.messages.map((m) => [m.channel, m.text])).toEqual([['dev', 'dev reply'], ['dev', 'dev two']])
    // One page of the channel's messages: no thread is read message by message, and no other channel is asked for.
    expect(api.requests).toEqual(['GET /boards/General/messages'])
    // Both go on from what it read: the next post there, and nothing it already had.
    await team.post('ops', { text: 'ops later' })
    await team.post('dev', { text: 'later' })
    expect((await team.channel('dev').messages({ after: latest.cursor })).messages.map((m) => m.text)).toEqual(['later'])
    expect((await team.poll({ channel: 'dev', after: latest.cursor })).events.map((e) => e.message?.text)).toEqual(['later'])
  })

  it("reads a channel's messages on from a cursor a page of the API's at a time, up to its limit, and from its first message after the cursor it answered before the channel was there", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const texts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `m${from + i}`)
    // Before the channel is there: nothing, and a cursor from before it had anything.
    const nothing = await team.channel('busy').messages()
    expect(nothing.messages).toEqual([])
    for (let i = 1; i <= 130; i++) {
      const posted = await team.post('busy', { text: `m${i}` })
      // What isn't a post is in the feed too, and is no message of the list's.
      if (i % 40 === 0) await team.react(posted.id, 'eyes')
    }
    api.requests.length = 0
    const start = await team.channel('busy').messages({ after: nothing.cursor, limit: 60 })
    expect(start.messages.map((m) => m.text)).toEqual(texts(1, 60))
    // Read from the feed's oldest change, never a thread at a time.
    expect(api.requests.filter((r) => r.includes('/threads'))).toEqual([])
    // Its cursor is one of the channel's own: the list goes on from it, 100 to a request, up to the read's limit.
    api.requests.length = 0
    const next = await team.channel('busy').messages({ after: start.cursor, limit: 150 })
    expect(next.messages.map((m) => m.text)).toEqual(texts(61, 130))
    // One page has them all, and the API says it caught up: no page is asked for past it.
    expect(api.requests).toEqual(['GET /boards/General/messages'])
    const some = await team.channel('busy').messages({ after: start.cursor, limit: 30 })
    expect(some.messages.map((m) => m.text)).toEqual(texts(61, 90))
    expect((await team.channel('busy').messages({ after: some.cursor, limit: 500 })).messages.map((m) => m.text)).toEqual(texts(91, 130))
    // The newest are 100 at most, however many the read asks for: the API lists no more at once.
    expect((await team.channel('busy').messages({ limit: 500 })).messages.map((m) => m.text)).toEqual(texts(31, 130))
    // A cursor that isn't one of its messages' reads nothing on: a message's ID, or a read of threads'.
    const threads = await team.threads({ channel: 'busy', limit: 1 })
    for (const after of [next.messages[0]!.id, threads.cursor])
      await expect(team.channel('busy').messages({ after })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
  }, 30_000)

  it("makes the team's board the first time a person uses it, and tells a project it needs a grant", async () => {
    const pong = handleOn(fakeMessageboard({ boardId: null }), 'project:prj_pong:production')
    await expect(pong.post('dev', { text: 'hello' })).rejects.toMatchObject({
      status: 403,
      code: 'board_not_granted',
      message: "this project has no access to the team's board (prj_pong, production).",
      hint: "Grant it: vb grants create --project prj_pong --environment production --scope team_test --can '*=read,post,react,label'",
    })
    const api = fakeMessageboard({ boardId: null })
    await handleOn(api).post('dev', { text: 'hello' })
    expect(api.requests.filter((r) => r === 'POST /boards/default')).toHaveLength(1)
    expect((await handleOn(api).channel('dev').messages()).messages.map((m) => m.text)).toEqual(['hello'])
  })

  it('says what the API says its credentials may do, and until when, and what any it lets in may when it says neither', async () => {
    const said = async (handle: ReturnType<typeof handleOn>) => {
      const { can, expiresAt } = await handle.me()
      return { can, expiresAt }
    }
    const everything = { can: { '*': ['read', 'post', 'react', 'label', 'sync', 'manage'] }, expiresAt: null }
    // A person may do what their team role lets them; a project, what any credentials the API lets in may.
    const api = fakeMessageboard({ roles: { u_jb: 'owner', u_ada: 'viewer' } })
    expect(await said(handleOn(api, 'user:u_jb'))).toEqual(everything)
    expect(await said(handleOn(api, 'user:u_ada'))).toEqual({ can: { '*': ['read', 'react'] }, expiresAt: null })
    expect(await said(handleOn(api, 'project:prj_pong:production'))).toEqual({ can: { '*': ['read', 'post', 'react', 'label', 'sync'] }, expiresAt: null })
    for (const role of ['member', 'developer'] as const) expect(await said(handleOn(fakeMessageboard({ roles: { u_jb: role } })))).toEqual(everything)
    // Credentials it says less of, and until when: board's own permissions, as it gives them.
    const expiresAt = Date.now() + 59 * 60_000
    const narrowed = fakeMessageboard({ me: { 'user:u_jb': { can: { 'pings/': ['read', 'post'], 'dev/': ['read', 'fly'] }, expiresAt } } })
    expect(await said(handleOn(narrowed))).toEqual({ can: { 'pings/': ['read', 'post'], 'dev/': ['read'] }, expiresAt: new Date(expiresAt).toISOString() })
    // As board's own me says it: a pattern board can't read dropped, so the summary compiles, what
    // each permission implies, as label does read, and a pattern left with nothing left out.
    const odd = fakeMessageboard({ me: { 'user:u_jb': { can: { 'dev*': ['label'], ops: ['label'], 'ci/': ['fly'] }, expiresAt: null } } })
    const { can } = await said(handleOn(odd))
    expect(can).toEqual({ ops: ['read', 'label'] })
    expect(compileAccess(can).summary()).toEqual(can)
    // Epoch seconds, as a JWT's exp, aren't 1970: under 10^12, a number is read as seconds.
    const seconds = Math.floor(expiresAt / 1000)
    const jwtStyle = fakeMessageboard({ me: { 'user:u_jb': { can: { '*': ['read'] }, expiresAt: seconds } } })
    expect((await said(handleOn(jwtStyle))).expiresAt).toBe(new Date(seconds * 1000).toISOString())
    // An API that says neither, as before it sent them: what any credentials it lets in may do, with no expiry.
    expect(await said(handleOn(fakeMessageboard({ me: false }), 'user:u_jb'))).toEqual({ can: { '*': ['read', 'post', 'react', 'label'] }, expiresAt: null })
  })

  it("says what the board's grants leave its credentials there, a channel they close included", async () => {
    const api = fakeMessageboard()
    const jb = handleOn(api, 'user:u_jb')
    const all = ['read', 'post', 'react', 'label', 'sync', 'manage']
    await jb.createGrant({ principals: [{ kind: 'everyone' }], can: { 'security/': [] } })
    await jb.createGrant({ principals: [{ kind: 'project', project: 'pong', environments: ['production'] }], can: { 'ci/': ['read', 'post'] } })
    expect((await jb.me()).can).toEqual({ '*': all, 'security/': [] })
    expect((await handleOn(api, 'project:prj_pong:production').me()).can).toEqual({
      '*': ['read', 'post', 'react', 'label', 'sync'],
      'ci/': ['read', 'post'],
      'security/': [],
    })
  })

  it('asks its board what its credentials may do there, and tells a project the board shuts out that it needs a grant', async () => {
    const api = fakeMessageboard()
    await handleOn(api, 'user:u_jb').me()
    expect(api.requests.filter((request) => request.endsWith('/me'))).toEqual(['GET /boards/General/me'])
    await expect(handleOn(fakeMessageboard({ boardId: null }), 'project:prj_pong:production').me()).rejects.toMatchObject({ status: 403, code: 'board_not_granted' })
  })

  it("never sends VERCEL_TOKEN: a deployment sends its own OIDC token, so its watchers register as its project, and anyone else BOARD_TOKEN or their login", async () => {
    for (const key of Object.keys(process.env)) if (/^(BOARD|VERCEL|CLAUDE|CODEX|GROK|CURSOR|PI_|AI_AGENT)/.test(key)) vi.stubEnv(key, '')
    onTestFinished(() => {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    })
    // The deployment's OIDC token, a JWT that names its own team, as Vercel's does.
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const oidc = `${part({ alg: 'none' })}.${part({ owner_id: 'team_test', exp: Math.floor(Date.now() / 1000) + 3600 })}.`
    const api = fakeMessageboard({ tokens: { [oidc]: 'project:prj_pong:production', k7Qe2mXa9vLp: 'user:u_bo' } })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init))
    // Someone set VERCEL_TOKEN so the app could call Vercel's API: a person's. BOARD_TOKEN is for a board at a URL.
    for (const [key, set] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_OIDC_TOKEN: oidc, VERCEL_TOKEN: 'user:u_jb', BOARD_TOKEN: 'k7Qe2mXa9vLp' })) vi.stubEnv(key, set)
    const backend = nodeVercel()
    onTestFinished(() => backend.close())
    const pong = board({ backend, url: 'https://pong.vercel.app/api/board', watch: { pings: { tail: 'pings', run: async () => {} } } })
    expect((await pong.me()).principal).toBe('vercel:project:prj_pong:production')
    await vi.waitFor(() => expect(api.registrations.get('vercel:project:prj_pong:production')).toMatchObject({ path: '/api/board' }))
    expect(credentialSource()).toBe('Vercel OIDC')
    // Off a deployment, in a terminal, CI or a sandbox: BOARD_TOKEN, then the login a CLI hands it, and never VERCEL_TOKEN.
    for (const [key, set] of Object.entries({ VERCEL: '', VERCEL_OIDC_TOKEN: '', VERCEL_ORG_ID: 'team_test', VERCEL_AUTH_TOKEN: 'user:u_ada' })) vi.stubEnv(key, set)
    expect((await board({ backend: nodeVercel() }).me()).principal).toBe('vercel:user:u_bo')
    expect(credentialSource()).toBe('BOARD_TOKEN')
    vi.stubEnv('BOARD_TOKEN', '')
    expect((await board({ backend: nodeVercel() }).me()).principal).toBe('vercel:user:u_ada')
    expect(credentialSource()).toBe('the Vercel CLI')
  })

  it("tells Vercel's API it's board, at its version, sent from its SDK, whichever credential goes", async () => {
    for (const key of Object.keys(process.env)) if (/^(BOARD|VERCEL|CLAUDE|CODEX|GROK|CURSOR|PI_|AI_AGENT)/.test(key)) vi.stubEnv(key, '')
    onTestFinished(() => {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    })
    const api = fakeMessageboard({ tokens: { k7Qe2mXa9vLp: 'user:u_bo' } })
    const agents: (string | null)[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      agents.push(new Headers(init?.headers).get('user-agent'))
      return api.fetch(input, init)
    })
    for (const [key, set] of Object.entries({ VERCEL_ORG_ID: 'team_test', BOARD_TOKEN: 'k7Qe2mXa9vLp' })) vi.stubEnv(key, set)
    expect((await board({ backend: nodeVercel() }).me()).principal).toBe('vercel:user:u_bo')
    // A login goes with the same.
    vi.stubEnv('BOARD_TOKEN', '')
    vi.stubEnv('VERCEL_AUTH_TOKEN', 'user:u_ada')
    expect((await board({ backend: nodeVercel() }).me()).principal).toBe('vercel:user:u_ada')
    expect(new Set(agents)).toEqual(new Set([`@vercel/board/${VERSION} (sdk)`]))
  })

  describe('a board by its name', () => {
    /** A handle on the team's board named `name`, through vercel(), as `principal`. */
    const named = (api: ReturnType<typeof fakeMessageboard>, name: string, principal = 'user:u_jb') =>
      board({ name, backend: vercel({ team: 'team_test', api: API, fetch: as(api, principal) }) })
    const lookups = (api: ReturnType<typeof fakeMessageboard>, request: string) => api.requests.filter((made) => made === request).length

    it('uses the board with that name, whatever its case, apart from the default board, and asks nothing to find it', async () => {
      const api = fakeMessageboard({ boards: [{ name: 'Security', id: 'brd_sec' }] })
      const security = named(api, 'security')
      await security.post('dev', { text: 'rotate the keys' })
      await security.post('dev', { text: 'done' })
      expect((await named(api, 'SECURITY').channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys', 'done'])
      expect((await handleOn(api).channel('dev').messages()).messages).toEqual([])
      // Where the board is says its ID, which the read of the board gave.
      expect(await security.discovery()).toMatchObject({ url: `${API}/v1/messageboard/boards/brd_sec?teamId=team_test` })
      // The default board is named General, so its name finds it too.
      expect(await named(api, 'general').discovery()).toMatchObject({ url: `${API}/v1/messageboard/boards/brd_test?teamId=team_test` })
      // Each path named its board, as the API takes one: none of it asked for the board's ID first.
      expect(lookups(api, 'GET /boards')).toBe(0)
    })

    it('finds or makes a board the API knows none by the name for, once, and goes on by its ID', async () => {
      const api = fakeMessageboard()
      const security = named(api, 'security')
      await security.post('dev', { text: 'rotate the keys' })
      await security.post('dev', { text: 'done' })
      const [first, ...rest] = api.requests.filter((made) => !made.endsWith('/me'))
      // The first request names it and is told there's none: it's looked up, made, and asked again.
      expect(first).toBe('POST /boards/security/threads')
      expect(rest.slice(0, 2)).toEqual(['GET /boards', 'POST /boards/ensure'])
      const { url } = await security.discovery()
      const id = /\/boards\/(brd_[^?]+)\?/.exec(url)![1]
      expect(rest.slice(2).filter((made) => made.endsWith('/threads'))).toEqual([`POST /boards/${id}/threads`, `POST /boards/${id}/threads`])
      expect(lookups(api, 'GET /boards')).toBe(1)
      expect((await security.channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys', 'done'])
    })

    it('asks for the ID of a board named . or .., which a path would read as a step', async () => {
      const api = fakeMessageboard({ boards: [{ name: '..', id: 'brd_up' }, { name: '.', id: 'brd_here' }] })
      for (const [name, id] of [['..', 'brd_up'], ['.', 'brd_here']] as const) {
        api.requests.length = 0
        const dots = named(api, name)
        await dots.post('dev', { text: `on ${id}` })
        // Looked up, as a name was before a path took one, and never put in a path.
        expect(api.requests.slice(0, 2)).toEqual(['GET /boards', `POST /boards/${id}/threads`])
        expect(api.requests.filter((made) => made.includes('/boards/.'))).toEqual([])
        expect((await dots.channel('dev').messages()).messages.map((m) => m.text)).toEqual([`on ${id}`])
      }
    })

    it('looks up a name that starts as an ID does, so it never names the board with that ID', async () => {
      const api = fakeMessageboard({ boards: [{ name: 'brd_legacy', id: 'brd_older' }, { name: 'security', id: 'brd_sec' }] })
      // A board named brd_… before the API refused the name is still reached, by the lookup, and never by a path.
      const older = named(api, 'brd_legacy')
      await older.post('dev', { text: 'still here' })
      expect(api.requests.slice(0, 2)).toEqual(['GET /boards', 'POST /boards/brd_older/threads'])
      expect(api.requests.filter((made) => made.includes('/boards/brd_legacy'))).toEqual([])
      expect((await named(api, 'brd_legacy').channel('dev').messages()).messages.map((m) => m.text)).toEqual(['still here'])
      // A name that is another board's ID names no board: nothing is written on that one, and a new board so named is the API's to refuse.
      await expect(named(api, 'brd_sec').post('dev', { text: 'not for security' })).rejects.toMatchObject({ status: 400, code: 'invalid_board_name' })
      expect((await named(api, 'security').channel('dev').messages()).messages).toEqual([])
      const found = board({ name: 'brd_sec', ensure: false, backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb') }) })
      await expect(found.channel('dev').messages()).rejects.toMatchObject({ status: 404, code: 'no_board' })
    })

    it('makes the board the first time its project uses it, granted to that project in its environment', async () => {
      const api = fakeMessageboard()
      await named(api, 'security', 'project:prj_pong:production').post('dev', { text: 'from pong' })
      expect(lookups(api, 'POST /boards/ensure')).toBe(1)
      // Another process of the project finds it, and makes nothing.
      await named(api, 'security', 'project:prj_pong:production').post('dev', { text: 'again' })
      expect(lookups(api, 'POST /boards/ensure')).toBe(1)
      // It's the team's: a person reads it.
      expect((await named(api, 'security').channel('dev').messages()).messages.map((m) => m.text)).toEqual(['from pong', 'again'])
      // The project's preview isn't granted it, and is told who fixes that.
      await expect(named(api, 'security', 'project:prj_pong:preview').post('dev', { text: 'from a preview' })).rejects.toMatchObject({
        status: 403,
        code: 'board_not_granted',
        origin: 'handle',
        message: 'this project has no access to board security (prj_pong, preview).',
        hint: "Grant it: vb grants create --project prj_pong --environment preview --name security --scope team_test --can '*=read,post,react,label'",
      })
    })

    it('makes the board for a person too, by default, once, as the team sees it', async () => {
      const api = fakeMessageboard()
      await named(api, 'security').post('dev', { text: 'rotate the keys' })
      // Another process finds it by its name, and makes nothing more.
      await named(api, 'security').post('dev', { text: 'done' })
      expect(lookups(api, 'POST /boards/ensure')).toBe(1)
      // It's the team's: someone else reads it by its name.
      expect((await named(api, 'security', 'user:u_ada').channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys', 'done'])
    })

    it('makes none for a caller that says ensure: false, and says there is none it can see', async () => {
      const api = fakeMessageboard()
      const found = (principal: string) => board({ name: 'security', ensure: false, backend: vercel({ team: 'team_test', api: API, fetch: as(api, principal) }) })
      for (const principal of ['user:u_jb', 'project:prj_pong:production'])
        await expect(found(principal).post('dev', { text: 'hi' })).rejects.toMatchObject({
          status: 404,
          code: 'no_board',
          origin: 'handle',
          message: 'no board named security on this team, or none you can see.',
        })
      expect(lookups(api, 'POST /boards/ensure')).toBe(0)
    })

    it("says a name is another board's that you can't see, and makes none", async () => {
      const api = fakeMessageboard({ boards: [{ name: 'vault', id: 'brd_vault', members: ['u_ada'] }] })
      const ensured = board({ name: 'Vault', ensure: true, backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb') }) })
      await expect(ensured.post('dev', { text: 'hi' })).rejects.toMatchObject({
        status: 409,
        code: 'board_name_taken',
        origin: 'handle',
        message: 'the board name Vault is taken.',
        hint: 'Pick another name, or ask whoever can see it for access.',
      })
      // Its member still reads it, and nothing was posted there.
      expect((await named(api, 'vault', 'user:u_ada').channel('dev').messages()).messages).toEqual([])
    })

    it('says a board was renamed, by its new name, instead of making one in its place', async () => {
      const api = fakeMessageboard({ boards: [{ name: 'platform', id: 'brd_ops' }], renamed: { ops: 'brd_ops' } })
      await expect(named(api, 'Ops').post('dev', { text: 'hi' })).rejects.toMatchObject({
        status: 409,
        code: 'board_renamed',
        origin: 'handle',
        message: 'the board Ops was renamed to platform.',
        hint: expect.stringContaining('platform'),
      })
      // The board under its new name has nothing from the refused post, and no board took the old name.
      expect((await named(api, 'platform').channel('dev').messages()).messages).toEqual([])
      expect(lookups(api, 'POST /boards/ensure')).toBe(1)
      await expect(board({ name: 'ops', ensure: false, backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb') }) }).post('dev', { text: 'hi' })).rejects.toMatchObject({ code: 'no_board' })
    })

    it('names a renamed board whose new name is 64 characters outside the BMP', async () => {
      const name = '🚀'.repeat(64)
      const api = fakeMessageboard({ boards: [{ name, id: 'brd_ops' }], renamed: { ops: 'brd_ops' } })
      await expect(named(api, 'ops').post('dev', { text: 'hi' })).rejects.toMatchObject({
        code: 'board_renamed',
        message: `the board ops was renamed to ${name}.`,
      })
    })

    it('finds a board by a name that fits in 64 characters once trimmed and NFC-normalized, as the API counts it', async () => {
      const long = 'é'.repeat(64)
      const api = fakeMessageboard({ boards: [{ name: long, id: 'brd_long' }] })
      for (const name of [long.normalize('NFD'), ` ${long} `])
        expect(await named(api, name).discovery()).toMatchObject({ url: `${API}/v1/messageboard/boards/brd_long?teamId=team_test` })
      expect(lookups(api, 'POST /boards/ensure')).toBe(0)
    })

    it('takes ensure only with a name', () => {
      expect(() => board({ ensure: true, backend: vercel({ team: 'team_test', api: API, fetch: as(fakeMessageboard(), 'user:u_jb') }) })).toThrow('ensure makes the board `name` names: pass name too')
    })

    it('takes the first board the API lists for a name an older board shares, and makes none', async () => {
      // The API lists the oldest first: here the default board, General, made before brd_old.
      const api = fakeMessageboard({ boards: [{ name: 'general', id: 'brd_old', granted: ['prj_pong:production'] }] })
      for (const principal of ['user:u_jb', 'project:prj_pong:production']) await named(api, 'General', principal).post('dev', { text: `from ${principal}` })
      expect((await handleOn(api).channel('dev').messages()).messages.map((m) => m.text)).toEqual(['from user:u_jb', 'from project:prj_pong:production'])
      expect(lookups(api, 'POST /boards/ensure')).toBe(0)
    })

    it("takes another team's board by its team and name, or that team's default board by its team alone", async () => {
      const api = fakeMessageboard({ slug: 'acme', boards: [{ name: 'security' }] })
      const teams: (string | null)[] = []
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const { searchParams } = new URL(String(input instanceof Request ? input.url : input))
        teams.push(searchParams.get('slug') ?? searchParams.get('teamId'))
        return as(api, 'user:u_jb')(input, init)
      }) as typeof globalThis.fetch
      await board({ team: 'acme', name: 'security', backend: vercel({ api: API, fetch }) }).post('dev', { text: 'for acme security' })
      await board({ team: 'acme', backend: vercel({ api: API, fetch }) }).post('dev', { text: "on acme's default board" })
      expect(new Set(teams)).toEqual(new Set(['acme']))
      expect((await handleOn(api).channel('dev').messages()).messages.map((m) => m.text)).toEqual(["on acme's default board"])
      expect((await named(api, 'security').channel('dev').messages()).messages.map((m) => m.text)).toEqual(['for acme security'])
      // vercel()'s own team is board()'s, or nothing binds.
      board({ team: 'acme', backend: vercel({ team: 'acme', api: API, fetch }) })
      expect(() => board({ team: 'acme', backend: vercel({ team: 'team_test', api: API, fetch }) })).toThrow('name the team once')
      // Its own board ID wins over the name, as the CLI's URL form passes it.
      const byId = board({ name: 'nope', backend: vercel({ board: 'brd_test', team: 'acme', api: API, fetch }) })
      expect((await byId.channel('dev').messages()).messages.map((m) => m.text)).toEqual(["on acme's default board"])
    })
  })

  it("says the team's ID in its discovery, though it's named by its slug", async () => {
    const api = fakeMessageboard({ slug: 'acme' })
    const team = board({ backend: vercel({ team: 'acme', api: API, fetch: as(api, 'user:u_jb') }) })
    expect(await team.discovery()).toMatchObject({ team_id: 'team_test' })
  })

  it("says the board's name in its discovery, and none to a caller who may not read the board", async () => {
    const api = fakeMessageboard({ boards: [{ name: 'Security', id: 'brd_sec' }] })
    expect(await handleOn(api).discovery()).toMatchObject({ name: 'General' })
    const security = board({ name: 'security', backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb') }) })
    expect(await security.discovery()).toMatchObject({ name: 'Security' })
    // Found as the team's default, by a caller who only posts: where it is, and no name.
    const poster = await withHeadersOn(api)({ 'x-board-can': 'dev/=post' }).discovery()
    expect(poster).toMatchObject({ url: `${API}/v1/messageboard/boards/brd_test?teamId=team_test` })
    expect(poster).not.toHaveProperty('name')
    // A handle narrowed with a can asks as it's narrowed: the name is for one that reads somewhere.
    const team = handleOn(api)
    expect(await team.as('fixer', { can: { 'dev/': ['read'] } }).discovery()).toMatchObject({ name: 'General' })
    // One that reads nowhere gets none, whatever the API would answer: the board isn't read for it.
    const reads = () => api.requests.filter((made) => /^GET \/boards\/[^/]+$/.test(made)).length
    const asked = reads()
    expect(await team.as('fixer', { can: { 'dev/': ['post'] } }).discovery()).not.toHaveProperty('name')
    expect(await team.as('fixer', { can: {} }).discovery()).not.toHaveProperty('name')
    expect(reads()).toBe(asked)
    // One on a board named by its ID still learns where it is, and no name it may not read.
    const onSecurity = board({ backend: vercel({ team: 'team_test', board: 'brd_sec', api: API, fetch: as(api, 'user:u_jb') }) })
    expect(await onSecurity.discovery()).toMatchObject({ name: 'Security' })
    const posting = await onSecurity.as('fixer', { can: { 'dev/': ['post'] } }).discovery()
    expect(posting).toMatchObject({ url: `${API}/v1/messageboard/boards/brd_sec?teamId=team_test` })
    expect(posting).not.toHaveProperty('name')
    // Named by its ID, it's read either way, so a credential that's narrowed itself is told it can't.
    const byId = board({ backend: vercel({ team: 'team_test', board: 'brd_sec', api: API, fetch: (input, init = {}) => as(api, 'user:u_jb')(input, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), 'x-board-can': 'dev/=post' } }) }) })
    await expect(byId.discovery()).rejects.toMatchObject({ status: 403 })
  })

  it("reads on from a cursor as the API's cursor, and asks for no page past one the API says caught up", async () => {
    const api = fakeMessageboard()
    const asked: URL[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/messages')) asked.push(url)
      return as(api, 'user:u_jb')(input, init)
    }
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    await team.post('busy', { text: 'm0' })
    const { cursor } = await team.channel('busy').messages()
    for (let i = 1; i <= 3; i++) await team.post('busy', { text: `m${i}` })
    asked.length = 0
    expect((await team.channel('busy').messages({ after: cursor })).messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3'])
    expect(asked.map((url) => [url.searchParams.get('cursor'), url.searchParams.has('after')])).toEqual([[cursor, false]])
    // A read that finds fewer than it asks for stops there too.
    asked.length = 0
    expect((await team.channel('busy').messages({ after: cursor, limit: 10 })).messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3'])
    expect(asked).toHaveLength(1)
  })

  it("reads past the API's page of 100 after a cursor, as many as a read asks for", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('busy', { text: 'm0' })
    const { cursor } = await team.channel('busy').messages()
    // The API's own cursor, so the read is the one-channel one.
    expect(cursor).toMatch(/^c1\./)
    for (let i = 1; i <= 130; i++) await team.post('busy', { text: `m${i}` })
    const after = await team.channel('busy').messages({ after: cursor, limit: 120 })
    expect(after.messages.map((m) => m.text)).toEqual(Array.from({ length: 120 }, (_, i) => `m${i + 1}`))
    // From the newest, it's the API's one page: it lists no further back.
    expect((await team.channel('busy').messages({ limit: 120 })).messages).toHaveLength(100)
  }, 30_000)

  it("waits on every channel's feed at once for a read across channels, asking nothing more until one answers", async () => {
    const api = fakeMessageboard()
    const changes: number[] = []
    const fetching = as(api, 'user:u_jb')
    const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/changes')) changes.push(Date.now())
      return fetching(input, init)
    }) as typeof fetch
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: counted, files: api.files }) })
    for (const channel of ['dev', 'ops', 'web']) await team.post(channel, { text: `hi ${channel}` })
    const { cursor } = await team.poll({})
    const waiting = team.poll({ after: cursor, wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    const settled = changes.length
    // Idle, the API hears nothing more: each channel's long-poll holds.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(changes.length).toBe(settled)
    const posted = Date.now()
    await team.post('ops', { text: 'later' })
    const page = await waiting
    expect(page.events.map((event) => event.message?.text)).toEqual(['later'])
    expect(Date.now() - posted).toBeLessThan(1000)
  }, 15_000)

  it('reads every channel at most once a second across channels, however busy the board, when the filter matches nothing', async () => {
    const api = fakeMessageboard()
    let changes = 0
    const fetching = as(api, 'user:u_jb')
    const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/changes')) changes++
      return fetching(input, init)
    }) as typeof fetch
    const team = board({ backend: vercel({ team: 'team_test', api: API, fetch: counted, files: api.files }) })
    for (const channel of ['dev', 'ops', 'web']) await team.post(channel, { text: `hi ${channel}` })
    const channels = (await team.channels()).channels.length
    const { cursor } = await team.poll({})
    const before = changes
    // No one by this name posts, so every change wakes the wait and the read finds nothing.
    const waiting = team.poll({ after: cursor, by: 'nobody', wait: 5 })
    const busy = setInterval(() => void team.post('ops', { text: 'busy' }), 50)
    const page = await waiting.finally(() => clearInterval(busy))
    expect(page.events).toEqual([])
    // A wait on each channel, which wakes at once, then a read of each every second for 5 seconds:
    // 1 + 6, and 1 to spare for a slow runner, where the first wake can miss its second. Waiting at
    // every wake, as each second's read did before it fell back, is 5 + 6.
    expect(changes - before).toBeLessThanOrEqual(channels * (1 + 6 + 1))
  }, 15_000)

  it("waits in a thread on its channel's feed alone, and reads no message a feed brought", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    for (const channel of ['dev', 'ops', 'web', 'docs']) await team.post(channel, { text: `hi ${channel}` })
    const root = await team.post('questions', { text: 'anyone?' })
    const count = () => ({
      feeds: api.requests.filter((r) => /\/changes$/.test(r)).length,
      byId: api.requests.filter((r) => /\/messages\/msg_/.test(r)).length,
    })
    // A wait in the thread: only `questions` has its messages, whatever else the board holds.
    api.requests.length = 0
    const waiting = team.poll({ re: root.id, wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await team.reply(root.id, { text: 'me!' })
    expect((await waiting).events.map((event) => event.message?.text)).toEqual(['me!'])
    // Its channel's feed alone: where it is now, a read, the wait, and the read once it wakes. With the
    // other four channels' feeds it is five times that.
    expect(count().feeds).toBeLessThanOrEqual(5)
    // Across the board, each change comes with its message: 20 posts cost no read by ID to show.
    const { cursor } = await team.poll({})
    for (let i = 0; i < 20; i++) await team.post(['dev', 'ops', 'web', 'docs'][i % 4]!, { text: `post ${i}` })
    api.requests.length = 0
    const everything = await team.poll({ after: cursor })
    expect(everything.events.map((event) => event.message?.text)).toEqual(Array.from({ length: 20 }, (_, i) => `post ${i}`))
    expect(count().byId).toBe(0)
  }, 15_000)

  it('waits after a message for what comes after it: not its own posting, and nothing older from a feed that runs past a page', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    // In its thread, from the message itself, as `vb wait --re 812 --after 812` asks.
    const root = await team.post('questions', { text: 'anyone?' })
    expect((await team.poll({ re: root.id, after: root.id, wait: 1 })).events).toEqual([])
    const waiting = team.poll({ re: root.id, after: root.id, wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await team.reply(root.id, { text: 'me!' })
    expect((await waiting).events.map((event) => event.message?.text)).toEqual(['me!'])
    // The API's feed comes a page at a time from its oldest change: 60 older posts are two pages before it.
    for (let i = 0; i < 60; i++) await team.post('busy', { text: `old ${i}` })
    const newest = await team.post('busy', { text: 'newest' })
    expect((await team.poll({ channel: 'busy', after: newest.id, wait: 2 })).events).toEqual([])
    const later = team.poll({ channel: 'busy', after: newest.id, wait: 5 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await team.post('busy', { text: 'after it' })
    const [event] = (await later).events
    expect(event?.message?.text).toBe('after it')
    // The cursor it came with goes on from there, as the `next:` a wait prints does: in another process, which holds
    // only its time, and in this one, where a second channel with pages of history hasn't caught up yet.
    for (let i = 0; i < 60; i++) await team.post('other', { text: `other ${i}` })
    const question = await team.post('busy', { text: 'q' })
    await team.reply(question.id, { text: 'answer' })
    const [answer] = (await team.poll({ after: question.id, wait: 5 })).events
    expect(answer?.message?.text).toBe('answer')
    expect((await handleOn(api).poll({ after: answer!.cursor, wait: 2 })).events).toEqual([])
    expect((await team.poll({ after: answer!.cursor, wait: 2 })).events).toEqual([])
  }, 30_000)

  it('finds an older thread by labels the API can only filter after it lists, and refuses a cursor it can’t read', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('dev', { text: 'open one', labels: { state: 'open' } })
    for (let i = 0; i < 5; i++) await team.post('dev', { text: `plain ${i}` })
    const { threads } = await team.threads({ channel: 'dev', label: { state: 'open|wip' }, limit: 2 })
    expect(threads.map((thread) => thread.message.text)).toEqual(['open one'])
    await expect(team.channel('dev').messages({ after: '!!' })).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
  })

  it('leaves a deleted root out of every read by its labels, though the API still lists it by them', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const open = { state: 'open' }
    const kept = await team.post('dev', { text: 'kept', labels: open })
    const keptReply = await team.reply(kept.id, { text: 'under kept' })
    const gone = await team.post('dev', { text: 'gone', labels: open })
    const goneReply = await team.reply(gone.id, { text: 'under gone' })
    const { cursor } = await team.poll({ label: open })
    await team.delete(gone.id)
    // The newest thread its labels find is the deleted one: a page of one fills past it.
    expect((await team.threads({ channel: 'dev', label: open, limit: 1 })).threads.map((t) => t.message.text)).toEqual(['kept'])
    await team.edit(goneReply.id, 'under gone, edited')
    await team.edit(keptReply.id, 'under kept, edited')
    const { events } = await team.poll({ label: open, after: cursor })
    expect(events.filter((event) => event.type === 'message.edited').map((event) => event.message?.text)).toEqual(['under kept, edited'])
  })

  // On Vercel's board the match happens in Vercel's API, and nothing in vercel() filters a watcher's
  // own events: this pins the API's fake to the rule the API follows, and that a match it hands out runs.
  it("runs a watcher on the check-in it scheduled itself, which the API's fake matches as Vercel's API should", async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const api = fakeMessageboard()
    const ran: string[] = []
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') }),
      url: 'https://pong.example/api/board',
      basePath: '/api/board',
      watch: {
        ci: {
          tail: 'builds',
          run: async ({ event, board: own }) => {
            if (event.type !== 'message.posted') return
            ran.push(event.message!.text)
            if (event.message!.schedule) await own.reply(event.message!.id, { text: 'still red' })
            else await own.schedule({ re: event.message!.id }, { text: 'check on CI', in: '5m' })
          },
        },
      },
    })
    await pong.me()
    while (!api.registrations.has('vercel:project:prj_pong:production')) await new Promise((resolve) => setTimeout(resolve, 5))
    const root = await handleOn(api).post('builds', { text: 'the build is red' })
    const wake = () => pong.fetch(new Request('https://pong.example/api/board/wake', { method: 'POST' })).then((response) => response.json())
    await expect(wake()).resolves.toEqual({ ran: 1 })
    // The API posts the check-in when it's due, as the watcher that scheduled it: its own write, and it still wakes it.
    const [schedule] = await pong.schedules({ re: root.id })
    api.send(schedule!.id)
    await expect(wake()).resolves.toEqual({ ran: 1 })
    expect(ran).toEqual(['the build is red', 'check on CI'])
    const { replies } = await pong.thread(root.id)
    expect(replies.map((reply) => [reply.text, reply.by.actor])).toEqual([
      ['check on CI', 'vercel:project:prj_pong:production+ci'],
      ['still red', 'vercel:project:prj_pong:production+ci'],
    ])
    // The reply it then wrote is its own too, and wakes nothing.
    await expect(wake()).resolves.toEqual({ ran: 0 })
  })

  it("registers a production deployment's watchers by its path, and runs what they matched when it's woken", async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const api = fakeMessageboard()
    const ran: string[] = []
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') }),
      url: 'https://pong.example/api/board',
      basePath: '/api/board',
      watch: {
        pings: {
          tail: 'pings',
          run: async ({ event, board: own }) => {
            ran.push(event.message!.text)
            await own.reply(event.message!.id, { text: 'pong' })
          },
        },
      },
    })
    await pong.me()
    while (!api.registrations.has('vercel:project:prj_pong:production')) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(api.registrations.get('vercel:project:prj_pong:production')).toMatchObject({ path: '/api/board' })
    await handleOn(api).post('pings', { text: 'ping' })
    const wake = () => pong.fetch(new Request('https://pong.example/api/board/wake', { method: 'POST' })).then((response) => response.json())
    await expect(wake()).resolves.toEqual({ ran: 1 })
    expect(ran).toEqual(['ping'])
    // Its reply is its own watcher's, which never wakes it.
    await expect(wake()).resolves.toEqual({ ran: 0 })
    // A wake-up carries back the hash it registered with: with the current one, nothing registers again.
    const registered = () => api.requests.filter((request) => request.startsWith('PUT ') && request.endsWith('/watchers')).length
    const before = registered()
    const { hash } = api.registrations.get('vercel:project:prj_pong:production')!
    await pong.fetch(new Request('https://pong.example/api/board/wake', { method: 'POST', headers: { 'x-board-watchers': hash } }))
    expect(registered()).toBe(before)
  })

  it("keeps the registration a call starts running after the response, through Vercel's waitUntil", async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const kept: Promise<unknown>[] = []
    const context = Symbol.for('@vercel/request-context')
    Reflect.set(globalThis, context, { get: () => ({ waitUntil: (task: Promise<unknown>) => void kept.push(task) }) })
    onTestFinished(() => void Reflect.deleteProperty(globalThis, context))
    const api = fakeMessageboard()
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') }),
      url: 'https://pong.example/api/board',
      basePath: '/api/board',
      watch: { pings: { tail: 'pings', run: async () => {} } },
    })
    await pong.me()
    // A function can freeze once it answers, so what the call started is handed to the platform to finish.
    expect(kept.length).toBeGreaterThan(0)
    await Promise.all(kept)
    expect(api.registrations.get('vercel:project:prj_pong:production')).toMatchObject({ path: '/api/board' })
  })

  it('registers a deployment off Vercel with no url, and pulls what its watchers match, with its env pulled too', async () => {
    // What `vercel env pull` writes to .env.local, and `vercel dev` sets: a dev server, which stays up.
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'development', VERCEL_TARGET_ENV: 'development', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const api = fakeMessageboard()
    const ran: string[] = []
    const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:development') })
    onTestFinished(() => backend.close())
    const pong = board({
      backend,
      url: 'https://pong.example/api/board',
      watch: {
        pings: {
          tail: 'pings',
          run: async ({ event, board: own }) => {
            if (event.type !== 'message.posted') return
            ran.push(event.message!.text)
            await own.reply(event.message!.id, 'pong')
          },
        },
      },
    })
    await pong.me()
    // With no path, and no url, which the API refuses: it pulls.
    await vi.waitFor(() => expect(api.registrations.has('vercel:project:prj_pong:development')).toBe(true))
    expect(api.registrations.get('vercel:project:prj_pong:development')!.path).toBeUndefined()
    // Nothing wakes it: it pulls the match itself.
    const ping = await handleOn(api, 'user:u_ada').post('pings', 'ping')
    await vi.waitFor(() => expect(ran).toEqual(['ping']))
    await vi.waitFor(async () => expect((await pong.thread(ping.id)).replies.map((reply) => [reply.text, reply.by.actor])).toEqual([['pong', 'vercel:project:prj_pong:development+pings']]))
  })

  it('hands out each match with the message the pull brought, and reads one by ID only where the pull brought none', async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'development', VERCEL_TARGET_ENV: 'development', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const handedOut = async (matchMessages: boolean) => {
      const api = fakeMessageboard({ matchMessages, channelNames: true })
      const ran: string[] = []
      const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:development') })
      onTestFinished(() => backend.close())
      const pong = board({ backend, url: 'https://pong.example/api/board', watch: { pings: { tail: 'pings', run: async ({ event }) => void ran.push(event.message!.text) } } })
      await pong.me()
      await vi.waitFor(() => expect(api.registrations.has('vercel:project:prj_pong:development')).toBe(true))
      const ada = handleOn(api, 'user:u_ada')
      api.requests.length = 0
      for (let i = 0; i < 5; i++) await ada.post('pings', `ping ${i}`)
      await vi.waitFor(() => expect(ran).toHaveLength(5))
      // Which messages were read by ID: the fallback reads each match's, the first sometimes twice.
      return { ran, byId: new Set(api.requests.filter((request) => /^GET .*\/messages\/msg_[^/]*$/.test(request))).size }
    }
    const pings = ['ping 0', 'ping 1', 'ping 2', 'ping 3', 'ping 4']
    expect(await handedOut(true)).toEqual({ ran: pings, byId: 0 })
    expect(await handedOut(false)).toEqual({ ran: pings, byId: 5 })
  })

  it('registers its path from a custom environment and a preview with no branch, and never pulls on its own there', async () => {
    onTestFinished(() => void vi.unstubAllEnvs())
    for (const [environment, env] of [
      ['staging', { VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: 'staging', VERCEL_GIT_COMMIT_REF: '' }],
      // A `vercel deploy` preview: it names no branch, and the API wakes that deployment itself.
      ['preview', { VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' }],
    ] as const) {
      for (const [name, value] of Object.entries({ VERCEL: '1', ...env })) vi.stubEnv(name, value)
      const api = fakeMessageboard()
      const ran: string[] = []
      const backend = vercel({ team: 'team_test', api: API, fetch: as(api, `project:prj_pong:${environment}`) })
      onTestFinished(() => backend.close())
      const pong = board({ backend, url: 'https://pong-abc123.vercel.app/api/board', watch: { pings: { tail: 'pings', run: async ({ event }) => void ran.push(event.message!.text) } } })
      await pong.me()
      await vi.waitFor(() => expect(api.registrations.has(`vercel:project:prj_pong:${environment}`)).toBe(true))
      expect(api.registrations.get(`vercel:project:prj_pong:${environment}`)).toMatchObject({ path: '/api/board' })
      expect(api.registrations.get(`vercel:project:prj_pong:${environment}`)!.branch).toBeUndefined()
      await handleOn(api, 'user:u_ada').post('pings', 'ping')
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect([environment, ran, api.requests.filter((request) => request.includes('/watchers/matches'))]).toEqual([environment, [], []])
    }
  })

  it('never pulls on its own on Vercel, even with a registration nothing wakes', async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const api = fakeMessageboard()
    const ran: string[] = []
    const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') })
    onTestFinished(() => backend.close())
    // A URL that isn't https, so no path comes of it: the registration it asks for would pull, off Vercel.
    const pong = board({ backend, url: 'http://pong.internal/api/board', watch: { pings: { tail: 'pings', run: async ({ event }) => void ran.push(event.message!.text) } } })
    const registered = await pong.fetch(new Request('http://pong.internal/api/board/watchers', { method: 'POST' }))
    expect(await registered.json()).toMatchObject({ url: null })
    await handleOn(api, 'user:u_ada').post('pings', 'ping')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(ran).toEqual([])
    expect(api.requests.filter((request) => request.includes('/watchers/matches'))).toEqual([])
  })

  it("makes, lists, and removes the syncs Vercel's API runs itself, each by its channel's name", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    // A sync is of a channel that's there, and none is made for one: a name mistyped, or a sync the API refuses, leaves no channel behind.
    await expect(team.createSync({ channel: 'alrets', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })).rejects.toMatchObject({ status: 404, code: 'channel_not_found' })
    expect(api.requests.filter((request) => request.startsWith('POST ') && (request.includes('/channels') || request.includes('/syncs')))).toEqual([])
    await team.post('alerts', 'the channel is there')
    await team.post('ops/alerts', 'and so is this one')
    // The Slack channel by its name: the sync is answered with its ID, and its workspace's.
    const made = await team.createSync({ channel: 'alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })
    expect(made).toEqual({
      id: expect.stringMatching(/^syn_/),
      channel: 'alerts',
      source: 'slack',
      slack: { app: 'slack/vercel', workspace: 'T0ACME', channel: 'C0ALERTS', name: 'alerts' },
      state: 'pending',
      reason: expect.stringMatching(/^someone in its Slack channel has to accept it with \/vercel board sync accept syn_\w+$/),
      by: 'vercel:user:u_jb',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    const other = await team.createSync({ channel: 'ops/alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#ops-alerts' } })
    expect((await team.syncs()).map((sync) => [sync.id, sync.channel])).toEqual([[made.id, 'alerts'], [other.id, 'ops/alerts']])
    expect((await team.syncs({ channel: 'alerts' })).map((sync) => sync.id)).toEqual([made.id])
    // One whose channel the API no longer lists is shown by the channel's ID, and hides no other sync.
    const kept = api.managedSyncs.get(other.id)!
    api.managedSyncs.set(other.id, { ...kept, channelId: 'chn_gone' })
    expect((await team.syncs()).map((sync) => [sync.id, sync.channel])).toEqual([[made.id, 'alerts'], [other.id, 'chn_gone']])
    api.managedSyncs.set(other.id, kept)
    // A channel that isn't there has none, and asks the API for none.
    expect(await team.syncs({ channel: 'nowhere' })).toEqual([])
    expect(await team.removeSync(made.id)).toMatchObject({ id: made.id, channel: 'alerts' })
    expect((await team.syncs()).map((sync) => sync.id)).toEqual([other.id])
    await expect(team.removeSync(made.id)).rejects.toMatchObject({ status: 404, code: 'sync_not_found' })
  })

  it("has Vercel's API sync a channel with a connector's events, named as the connector is and sent as it's asked for", async () => {
    const api = fakeMessageboard({ connectors: { scl_jira1: { uid: 'jira/acme', service: 'jira' }, scl_tg1: { uid: 'telegram/acme', service: 'telegram' } } })
    const team = handleOn(api)
    await team.post('issues', 'the channel is there')
    // What the API says of a service it has no default for is its refusal, and nothing is made.
    await expect(team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'telegram/acme' } })).rejects.toMatchObject({ status: 400, code: 'connect_no_default' })
    await expect(team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'jira/nope', raw: true } })).rejects.toMatchObject({ status: 404, code: 'connector_not_found' })
    expect(await team.syncs()).toEqual([])
    // A service it has a default for is synced as asked, with no `raw`: neither sent nor answered.
    const defaulted = await team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'jira/acme' } })
    expect(defaulted.connect).toStrictEqual({ connector: 'jira/acme', service: 'jira' })
    expect(api.managedSyncs.get(defaulted.id)?.connect).toStrictEqual({ id: 'scl_jira1', connector: 'jira/acme', service: 'jira' })
    expect(await team.removeSync(defaulted.id)).toEqual(defaulted)
    // By its ID: the sync is answered with the connector's name and its service, and nothing of its ID.
    const made = await team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'scl_jira1', raw: true } })
    expect(made).toEqual({
      id: expect.stringMatching(/^syn_/),
      channel: 'issues',
      source: 'connect',
      connect: { connector: 'jira/acme', service: 'jira', raw: true },
      state: 'active',
      by: 'vercel:user:u_jb',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    expect(await team.syncs({ channel: 'issues' })).toEqual([made])
    await expect(team.createSync({ channel: 'issues', source: 'connect', connect: { connector: 'jira/acme', raw: true } })).rejects.toMatchObject({ status: 409, code: 'sync_exists' })
    expect(await team.removeSync(made.id)).toEqual(made)
    expect(await team.syncs()).toEqual([])
  })

  it('mirrors a Slack channel once someone there agrees, and says what state each sync is in, and why', async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    await team.post('alerts', 'the channel is there')
    await team.post('support', 'and so is this one')
    const mirror = await team.createSync({ channel: 'alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })
    // Asked for from outside the Slack channel: nothing syncs until the channel says yes.
    expect(mirror).toMatchObject({
      channel: 'alerts',
      source: 'slack',
      slack: { app: 'slack/vercel', workspace: 'T0ACME', channel: 'C0ALERTS', name: 'alerts' },
      state: 'pending',
      reason: expect.stringMatching(/^someone in its Slack channel has to accept it with \/vercel board sync accept syn_\w+$/),
    })
    const other = await team.createSync({ channel: 'support', source: 'slack', slack: { app: 'slack/vercel', channel: '#support' } })
    // What Slack does next is its to say: one channel agrees, and the app is removed from the other.
    api.managedSyncs.set(mirror.id, { ...api.managedSyncs.get(mirror.id)!, state: 'active', reason: undefined })
    api.managedSyncs.set(other.id, { ...api.managedSyncs.get(other.id)!, state: 'paused', reason: "Vercel's Slack app can no longer reach the channel" })
    expect((await team.syncs()).map(({ id, state, reason }) => [id, state, reason])).toEqual([
      [mirror.id, 'active', undefined],
      [other.id, 'paused', "Vercel's Slack app can no longer reach the channel"],
    ])
  })

  it("shows typing where the syncs the board runs itself have a thread, which a handle with no sync asks Vercel's API for", async () => {
    const api = fakeMessageboard({ roles: { u_viewer: 'viewer' } })
    const team = handleOn(api)
    const root = await team.post('alerts', 'the deploy is stuck')
    const mirror = await team.createSync({ channel: 'alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })
    // Nothing mirrors the channel until someone in its Slack channel agrees.
    expect(await team.typing(root.id)).toEqual([])
    api.managedSyncs.set(mirror.id, { ...api.managedSyncs.get(mirror.id)!, state: 'active', reason: undefined })
    const reply = await team.reply(root.id, { text: 'looking' })
    // Any message of the thread names it, and the status goes as it was given.
    expect(await team.typing(reply.id, 'reading the logs…')).toEqual([expect.stringMatching(/^slack-T0ACME:C0ALERTS:thr_/)])
    // A lease goes as it was given too, and none is sent when none is: how long it lasts then is the API's to say.
    expect(await team.as('fixer').typing(root.id, undefined, { lease: 30 })).toHaveLength(1)
    expect(api.typed.slice(-2)).toEqual([
      { message: reply.id, by: 'vercel:user:u_jb', status: 'reading the logs…', targets: [expect.any(String)] },
      { message: root.id, by: 'vercel:user:u_jb+fixer', lease: 30, targets: [expect.any(String)] },
    ])
    // The API decides who may, as it does for a reply: one who only reads may not, and a handle narrowed to reading neither.
    await expect(handleOn(api, 'user:u_viewer').typing(root.id)).rejects.toMatchObject({ status: 403 })
    await expect(team.as('reader', { can: ['read'] }).typing(root.id)).rejects.toMatchObject({ status: 403 })
    await expect(team.typing('msg_00000000-0000-4000-8000-000000000000_1')).rejects.toMatchObject({ status: 404, code: 'message_not_found' })
    const asked = api.requests.length
    await expect(team.typing('not-a-message')).rejects.toMatchObject({ status: 404, code: 'message_not_found' })
    expect(api.requests).toHaveLength(asked)
  })

  it("reads who's typing from Vercel's API: each thread by its first message, its channel by name, and its actor as the board shows them", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api)
    const root = await team.post('alerts', 'the deploy is stuck')
    const reply = await team.reply(root.id, { text: 'looking' })
    const elsewhere = await team.post('alerts/eu', 'and in fra1')
    /** The first list a read answers. */
    const now = async (query?: { channel?: string }) => {
      for await (const typing of team.listTyping(query)) return typing
      return []
    }
    expect(await now()).toEqual([])
    await team.typing(reply.id, 'reading the logs…', { lease: 30 })
    await team.as('fixer').typing(elsewhere.id, undefined, { lease: 30 })
    expect(await now()).toEqual([
      { thread: root.id, channel: 'alerts', actor: expect.objectContaining({ id: 'vercel:user:u_jb', kind: 'person' }), status: 'reading the logs…' },
      { thread: elsewhere.id, channel: 'alerts/eu', actor: expect.objectContaining({ id: 'vercel:user:u_jb+fixer', kind: 'agent', handle: 'fixer' }) },
    ])
    expect((await now({ channel: 'alerts' })).map((one) => one.channel)).toEqual(['alerts'])
    expect((await now({ channel: 'alerts/' })).map((one) => one.channel)).toEqual(['alerts', 'alerts/eu'])
    // Whoever posts in a thread is no longer typing there.
    await team.reply(root.id, { text: 'it was the cache' })
    expect((await now()).map((one) => one.thread)).toEqual([elsewhere.id])

    // The API holds one read 25 seconds at most and refuses a longer one: the backend asks for a part of a longer wait at a time.
    const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb'), files: api.files })
    board({ backend })
    const caller = { self: null, origin: { via: { kind: 'client', name: null } } } as Caller
    const signal = new AbortController().signal
    const { cursor } = await backend.listTyping(caller, {}, signal)
    const waiting = backend.listTyping(caller, { after: cursor, wait: 300 }, signal)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await team.typing(root.id, 'back on it', { lease: 30 })
    expect((await waiting).typing.map((one) => one.status)).toEqual([undefined, 'back on it'])

    // The API answers a read with the actors it names: showing who's typing by name asks for no actor apart.
    const naming = fakeMessageboard({ inlineActors: true })
    const fixer = handleOn(naming).as('fixer')
    const typed = await fixer.post('alerts', 'on it')
    await fixer.typing(typed.id)
    const reader = handleOn(naming, 'user:u_ada')
    naming.requests.length = 0
    for await (const typing of reader.listTyping()) {
      expect(typing).toEqual([{ thread: typed.id, channel: 'alerts', actor: expect.objectContaining({ id: 'vercel:user:u_jb+fixer', kind: 'agent', name: 'fixer' }) }])
      break
    }
    expect(naming.requests.filter((request) => request.includes('/actors'))).toEqual([])
  })

  it("says what Vercel's API says of a sync it won't make: one that names no Slack channel, a caller that can't sync there", async () => {
    const api = fakeMessageboard({ roles: { u_viewer: 'viewer' } })
    await handleOn(api).post('alerts', 'the channel is there')
    await expect(handleOn(api).createSync({ channel: 'alerts', source: 'slack' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    await expect(handleOn(api, 'user:u_viewer').createSync({ channel: 'alerts', source: 'slack', slack: { app: 'slack/vercel', channel: '#alerts' } })).rejects.toMatchObject({ status: 403 })
    expect(await handleOn(api).syncs()).toEqual([])
  })

  it('never sends Vercel\'s API a url to wake, and the API takes none', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    await expect(pong.register({ url: 'https://pong.example/api/board', watch: {} })).rejects.toMatchObject({ status: 400, code: 'invalid_request', origin: 'handle' })
    expect(api.requests.filter((request) => request.startsWith('PUT '))).toEqual([])
    const sent = await as(api, 'project:prj_pong:production')(`${API}/v1/messageboard/boards/brd_test/watchers?teamId=team_test`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://pong.example/api/board', watch: {} }),
    })
    expect(sent.status).toBe(400)
    expect(api.registrations.size).toBe(0)
  })

  describe("a person's watchers", () => {
    /** A board run as `principal`, as `next dev` on a laptop runs one, with its watchers in config. */
    function personal(api: ReturnType<typeof fakeMessageboard>, watch: Record<string, Watcher>, principal = 'user:u_jb') {
      const backend = vercel({ team: 'team_test', api: API, fetch: as(api, principal) })
      onTestFinished(() => backend.close())
      return { backend, team: board({ backend, url: 'http://localhost:3000/api/board', watch }) }
    }
    /** Until its tails have read the head of the feed: what's posted after that, they run. */
    // A read of the feed the API took: one it refuses for a parameter it doesn't know has read no head.
    const following = (api: ReturnType<typeof fakeMessageboard>) => vi.waitFor(() => expect(api.feedReads()).toBeGreaterThan(0))

    it('run in this process as tails from the head, registering nothing, and never on their own writes', async () => {
      const api = fakeMessageboard()
      const ada = handleOn(api, 'user:u_ada')
      await ada.post('pings', 'before it started')
      const ran: string[] = []
      const { team } = personal(api, {
        pings: {
          tail: 'pings',
          run: async ({ event, board: own }) => {
            if (event.type !== 'message.posted') return
            ran.push(event.message!.text)
            await own.reply(event.message!.id, 'pong')
          },
        },
      })
      await team.me()
      await following(api)
      const ping = await ada.post('pings', 'ping')
      await vi.waitFor(() => expect(ran).toEqual(['ping']))
      await vi.waitFor(async () => expect((await team.thread(ping.id)).replies.map((reply) => [reply.text, reply.by.actor])).toEqual([['pong', 'vercel:user:u_jb+pings']]))
      // The next post comes after its reply in the feed: by then the reply was seen, and ran nothing.
      await ada.post('pings', 'ping again')
      await vi.waitFor(() => expect(ran).toEqual(['ping', 'ping again']))
      expect(api.registrations.size).toBe(0)
      expect(api.requests.filter((request) => request.includes('/watchers'))).toEqual([])
    })

    it('run on a message that mentions who their tail names, with a trailing / an agent of theirs too, and on no other', async () => {
      const api = fakeMessageboard()
      await handleOn(api, 'user:u_ada').post('pings', 'here')
      const ran: string[] = []
      const under: string[] = []
      const { team } = personal(api, {
        pinged: { tail: 'pings --mentions @ada', run: async ({ event }) => void ran.push(event.message!.text) },
        hers: { tail: 'pings --mentions @ada/', run: async ({ event }) => void under.push(event.message!.text) },
      })
      await team.me()
      await following(api)
      const bob = handleOn(api, 'user:u_bob')
      await bob.post('pings', 'ada said so')
      await bob.post('pings', '@ada can you look?')
      await bob.post('pings', 'thanks')
      await vi.waitFor(() => expect(ran).toEqual(['@[vercel:user:u_ada] can you look?']))
      // What came after the mention was read too, and ran nothing. Her name alone is her alone: a mention of her
      // agent runs only the watcher that asked for what is under her.
      await bob.post('pings', 'cc @[vercel:user:u_ada+claude]')
      await bob.post('pings', '@ada thanks')
      await vi.waitFor(() => expect(under).toEqual(['@[vercel:user:u_ada] can you look?', 'cc @[vercel:user:u_ada+claude]', '@[vercel:user:u_ada] thanks']))
      await vi.waitFor(() => expect(ran).toEqual(['@[vercel:user:u_ada] can you look?', '@[vercel:user:u_ada] thanks']))
      expect(api.registrations.size).toBe(0)
    })

    it('run as tails in a dev server with its env pulled, which says VERCEL=1 in development', async () => {
      for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'development', VERCEL_TARGET_ENV: 'development', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
      onTestFinished(() => void vi.unstubAllEnvs())
      const api = fakeMessageboard()
      const ada = handleOn(api, 'user:u_ada')
      await ada.post('pings', 'before it started')
      const { ran, watch } = pinger()
      const { team } = personal(api, watch)
      await team.me()
      await following(api)
      const ping = await ada.post('pings', 'ping')
      await vi.waitFor(() => expect(ran).toEqual(['ping']))
      await vi.waitFor(async () => expect((await team.thread(ping.id)).replies.map((reply) => [reply.text, reply.by.actor])).toEqual([['pong', 'vercel:user:u_jb+pings']]))
      expect(api.requests.filter((request) => request.includes('/watchers'))).toEqual([])
    })

    it('try a run that throws again, and post its reply once', async () => {
      const api = fakeMessageboard()
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => errors.mockRestore())
      let tries = 0
      const { team } = personal(api, {
        pings: {
          tail: 'pings',
          run: async ({ event, board: own }) => {
            if (event.type !== 'message.posted') return
            await own.reply(event.message!.id, 'pong')
            if (++tries === 1) throw new Error('down')
          },
        },
      }, 'app:oac_1')
      const ada = handleOn(api, 'user:u_ada')
      await ada.post('pings', 'before it started')
      await team.me()
      await following(api)
      const ping = await ada.post('pings', 'ping')
      await vi.waitFor(() => expect(tries).toBe(2), { timeout: 5_000 })
      expect((await team.thread(ping.id)).replies.map((reply) => reply.text)).toEqual(['pong'])
    })

    /** A pings watcher that replies pong, and what it ran on. */
    const pinger = () => {
      const ran: string[] = []
      const watch: Record<string, Watcher> = {
        pings: {
          tail: 'pings',
          run: async ({ event, board: own }) => {
            if (event.type !== 'message.posted') return
            ran.push(event.message!.text)
            await own.reply(event.message!.id, 'pong')
          },
        },
      }
      return { ran, watch }
    }

    it("start no tails on a deployment whose credentials aren't its own: a fetch's that sends a person's", async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      onTestFinished(() => {
        errors.mockRestore()
        vi.unstubAllEnvs()
      })
      const api = fakeMessageboard()
      const ada = handleOn(api, 'user:u_ada')
      await ada.post('pings', 'before it started')
      for (const [key, set] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production' })) vi.stubEnv(key, set)
      const { ran, watch } = pinger()
      const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'user:u_jb') })
      onTestFinished(() => backend.close())
      const team = board({ backend, url: 'https://pong.vercel.app/api/board', watch })
      await team.me()
      await ada.post('pings', 'ping as jb')
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(ran).toEqual([])
      // It neither read the feed nor asked to register.
      expect(api.requests.filter((request) => request.endsWith('/changes') || request.includes('/watchers'))).toEqual([])
    })

    it("answer a wake-up with nothing run and a registration with watchers_need_project, asking the API nothing", async () => {
      const api = fakeMessageboard()
      const { backend, team } = personal(api, { pings: { tail: 'pings', run: async () => {} } })
      const wake = await team.fetch(new Request('http://localhost:3000/api/board/wake', { method: 'POST' }))
      expect(await wake.json()).toEqual({ ran: 0 })
      const registering = await team.fetch(new Request('http://localhost:3000/api/board/watchers', { method: 'POST' }))
      expect([registering.status, (await registering.json()).error.code]).toEqual([403, 'watchers_need_project'])
      await expect(backend.registerWatchers()).rejects.toMatchObject({ status: 403, code: 'watchers_need_project', origin: 'handle' })
      expect(api.requests.filter((request) => request.includes('/watchers'))).toEqual([])
    })
  })

  it("passes the conformance kit's sync as a project, through Vercel's API's sync routes", async () => {
    const api = fakeMessageboard()
    const report = await conformance(handleOn(api, 'project:prj_pong:production'), { withHeaders: withHeadersOn(api, 'project:prj_pong:production') })
    expect(Object.fromEntries(report.checks.filter((check) => check.group === 'sync').map((check) => [check.name, check.status]))).toEqual({
      "keeps sync's records: an import as a profile of its importer, its lookups by platform ID, a receipt, and where it's synced": 'passed',
      "carries a file an import copied for a link: named as the board stored it, read by its ID, and let go with a links write without it": 'passed',
      "meets a platform user an import's text mentions: an actor as one who wrote would be, whom the text names by that actor's ID": 'passed',
      'shows the person a sync says a platform user is beside them, who stays the platform user, until an import of theirs says no one': 'passed',
      "queues a platform thread's events in its sync's inbox once, and leases each after the one before is acked": 'passed',
      "takes an edit of a long message in its sync's inbox, under the longest event ID the protocol allows, and refuses a longer one": 'passed',
      'hands a sync each message change as a match of its @sync watcher': 'passed',
      'keeps noSync on a post and a reply, so sync sends neither': 'passed',
      "says what a reply's author sent for its noSync, not what its thread does": 'passed',
      "refuses a caller narrowed with x-board-can sync's records: imports, receipts, and the inbox": 'passed',
    })
  }, 30_000)

  it("passes the conformance kit's watchers as a project too, registering a path on its own project", async () => {
    const api = fakeMessageboard()
    const report = await conformance(handleOn(api, 'project:prj_pong:production'), { withHeaders: withHeadersOn(api, 'project:prj_pong:production') })
    expect(report.checks.filter((check) => check.group === 'watchers').map((check) => check.status)).toEqual(['passed', 'passed', 'passed'])
  }, 30_000)

  it('registers a path on its own project on Vercel, which the API wakes through its Deployment Protection', async () => {
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    try {
      const api = fakeMessageboard()
      const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') })
      board({ backend, url: 'https://pong.vercel.app/api/board', watch: { ping: { tail: 'pings', run: async () => {} } } })
      expect(await backend.registerWatchers()).toMatchObject({ path: '/api/board' })
      expect(api.registrations.get('vercel:project:prj_pong:production')).toMatchObject({ path: '/api/board' })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('registers again on a later use when its first registration fails', async () => {
    const api = fakeMessageboard()
    let failing = true
    const flaky: typeof fetch = async (input, init) => {
      if (failing && init?.method === 'PUT') {
        failing = false
        return Response.json({ error: { code: 'internal', message: 'boom' } }, { status: 500 })
      }
      return as(api, 'project:prj_pong:production')(input, init)
    }
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: flaky }),
      url: 'https://pong.example/api/board',
      watch: { pings: { tail: 'pings', run: async () => {} } },
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const clock = vi.spyOn(Date, 'now')
    try {
      await pong.me()
      await vi.waitFor(() => expect(failing).toBe(false))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(api.registrations.size).toBe(0)
      // Not on every request while it's failing: once the wait between tries is over.
      const at = Date.now()
      clock.mockReturnValue(at + 11_000)
      await pong.me()
      await vi.waitFor(() => expect(api.registrations.has('vercel:project:prj_pong:production')).toBe(true))
    } finally {
      clock.mockRestore()
      errors.mockRestore()
    }
  })

  it("turns a tail into the API's filter, and refuses what the API can't match", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api, 'project:prj_pong:production')
    await handleOn(api).post('general', { text: 'hi' })
    await handleOn(api).as('claude/812').post('general', { text: 'hi' })
    const tails = {
      open: 'dev/ --label status=open|draft --text "is failing"',
      mine: 'general --by me',
      session: 'general --by julian/claude/812',
      agent: 'general --by julian/claude',
      agentAndUnder: 'general --by julian/claude/',
      person: 'general --by julian',
      personAndUnder: 'general --by julian/',
      byId: 'general --by vercel:user:u_jb+claude',
      byIdAndUnder: 'general --by vercel:user:u_jb+claude/',
    }
    await team.register({ url: null, watch: Object.fromEntries(Object.entries(tails).map(([id, tail]) => [id, { tail }])) })
    const authors = (...ids: string[]) => ({ filter: { channelIds: ['general'], authors: ids } })
    expect(api.registrations.get('vercel:project:prj_pong:production')?.watch).toEqual({
      open: { filter: { channelTree: 'dev', text: 'is failing', labels: [{ key: 'status', values: ['open', 'draft'] }] } },
      mine: authors('vercel:project:prj_pong:production'),
      // A profile under an agent, by the ID it has under it: the API lists none of those.
      session: authors('vercel:user:u_jb+claude/812'),
      // The API reads an author as board reads a name: that actor alone, and with a trailing /, everyone under it too.
      agent: authors('vercel:user:u_jb+claude'),
      agentAndUnder: authors('vercel:user:u_jb+claude/'),
      person: authors('vercel:user:u_jb'),
      personAndUnder: authors('vercel:user:u_jb/'),
      byId: authors('vercel:user:u_jb+claude'),
      byIdAndUnder: authors('vercel:user:u_jb+claude/'),
    })
    await expect(team.register({ url: null, watch: { w: { tail: 'general --source slack' } } })).rejects.toMatchObject({ status: 400, code: 'bad_watcher' })
  })

  it("turns a tail's --mentions into the terms and prefixes the API matches: the name and who goes by it now, and with a trailing / what is under each", async () => {
    const api = fakeMessageboard()
    await handleOn(api, 'user:u_ada').post('general', 'here')
    const team = handleOn(api, 'project:prj_pong:production')
    const tails = {
      pinged: 'general --mentions @ada',
      hers: 'general --mentions @ada/',
      agent: '--mentions=vercel:user:u_ada+claude',
      sessions: '--mentions=vercel:user:u_ada+claude/',
      nobody: '--mentions @ghost',
      nobodys: '--mentions @ghost/',
    }
    await team.register({ url: null, watch: Object.fromEntries(Object.entries(tails).map(([id, tail]) => [id, { tail }])) })
    expect(api.registrations.get('vercel:project:prj_pong:production')?.watch).toEqual({
      // A name is who goes by it, alone.
      pinged: { filter: { channelIds: ['general'], mentions: { terms: ['ada', 'vercel:user:u_ada'] } } },
      // With a trailing /, what is under the handle and under each who goes by it too.
      hers: { filter: { channelIds: ['general'], mentions: { terms: ['ada', 'vercel:user:u_ada'], prefixes: ['ada/', 'vercel:user:u_ada+'] } } },
      agent: { filter: { mentions: { terms: ['vercel:user:u_ada+claude'] } } },
      // Under an agent are its sessions (`…+claude/812`).
      sessions: { filter: { mentions: { terms: ['vercel:user:u_ada+claude'], prefixes: ['vercel:user:u_ada+claude/'] } } },
      // A handle no one has yet is matched as typed, which is how a message that names it keeps it.
      nobody: { filter: { mentions: { terms: ['ghost'] } } },
      nobodys: { filter: { mentions: { terms: ['ghost'], prefixes: ['ghost/'] } } },
    })
    // Listed, each reads as a tail again, with the / it was asked with.
    expect((await team.watchers())[0]!.watch).toEqual({
      pinged: { tail: 'general --mentions=ada' },
      hers: { tail: 'general --mentions=ada/' },
      agent: { tail: '--mentions=vercel:user:u_ada+claude' },
      sessions: { tail: '--mentions=vercel:user:u_ada+claude/' },
      nobody: { tail: '--mentions=ghost' },
      nobodys: { tail: '--mentions=ghost/' },
    })
  })

  it("refuses a tail's --mentions the API takes no filter for, before it registers: more than 50 who go by a name, or an ID past 600 characters", async () => {
    const api = fakeMessageboard({ projects: { prj_www: 'www' } })
    // A project's deployments go by its name: 50 of them fit a filter's terms beside the name, and one more doesn't.
    for (let n = 0; n < 49; n++) await handleOn(api, `project:prj_www:env_${n}`).post('general', 'deployed')
    const team = handleOn(api, 'project:prj_pong:production')
    await team.register({ url: null, watch: { w: { tail: '--mentions @www' } } })
    expect(api.registrations.get('vercel:project:prj_pong:production')!.watch.w!.filter.mentions!.terms).toHaveLength(50)
    await handleOn(api, 'project:prj_www:env_49').post('general', 'deployed')
    // As its next deployment registers: a handle keeps who it listed.
    const next = handleOn(api, 'project:prj_pong:production')
    const before = api.requests.length
    for (const tail of ['--mentions @www', `--mentions=vercel:user:${'u'.repeat(600)}`]) {
      await expect(next.register({ url: null, watch: { w: { tail } } })).rejects.toMatchObject({ status: 400, code: 'bad_watcher' })
    }
    expect(api.requests.slice(before).filter((request) => request.startsWith('PUT '))).toEqual([])
  })

  it("runs a deployment's watcher on a message that mentions who its tail names, with a trailing / who is under them too, and on no other", async () => {
    const api = fakeMessageboard()
    const ran: string[] = []
    const under: string[] = []
    // The board has met her before the watcher registers: who goes by a handle is looked up then.
    await handleOn(api, 'user:u_ada').post('general', 'here')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') }),
      url: 'https://pong.example/api/board',
      basePath: '/api/board',
      watch: {
        pinged: { tail: '--mentions @ada', run: async ({ event }) => void ran.push(event.message!.text) },
        hers: { tail: '--mentions @ada/', run: async ({ event }) => void under.push(event.message!.text) },
      },
    })
    await pong.me()
    while (!api.registrations.has('vercel:project:prj_pong:production')) await new Promise((resolve) => setTimeout(resolve, 5))
    const julian = handleOn(api)
    await julian.post('general', 'ada said the deploy is fine')
    // The board writes the handle as her ID, which is how the message mentions her.
    await julian.post('general', '@ada can you look?')
    await julian.post('dev', 'and @[vercel:user:u_ada+claude] too')
    await julian.post('dev', 'or its session, @[vercel:user:u_ada+claude/812]')
    await julian.post('dev', 'cc @[vercel:user:u_bob]')
    await pong.fetch(new Request('https://pong.example/api/board/wake', { method: 'POST' }))
    expect(ran).toEqual(['@[vercel:user:u_ada] can you look?'])
    expect(under).toEqual(['@[vercel:user:u_ada] can you look?', 'and @[vercel:user:u_ada+claude] too', 'or its session, @[vercel:user:u_ada+claude/812]'])
  })

  it("leaves how many watchers a registration holds to the API", async () => {
    const api = fakeMessageboard()
    const team = handleOn(api, 'project:prj_pong:production')
    const watch = Object.fromEntries(Array.from({ length: REGISTERED_WATCHERS_MAX + 1 }, (_, i) => [`w${i}`, { tail: 'general' }]))
    await team.register({ url: null, watch })
    expect(Object.keys(api.registrations.get('vercel:project:prj_pong:production')!.watch)).toHaveLength(REGISTERED_WATCHERS_MAX + 1)
  })

  it('schedules a thread and a reply in the API, in its times, and each send says which schedule posted it', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const root = await pong.post('pings', { text: 'root' })
    const before = Date.now()
    const reply = await pong.as('claude').schedule({ re: root.id }, { text: 'check in', in: '1h', every: '30m', for: '7d', noSync: true })
    const kept = api.schedules.get(reply.id)!
    expect(kept).toMatchObject({ threadId: root.thread, every: 30 * 60_000, text: 'check in' })
    expect(kept.firstAt).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(kept.until).toBe(kept.firstAt + 7 * 86_400_000)
    expect(reply).toMatchObject({ channel: 'pings', re: root.id, every: 30 * 60_000, times: null, sent: 0, state: 'pending', canceled: null, by: { actor: 'vercel:project:prj_pong:production+claude', profile: 'claude' }, author: { kind: 'agent', handle: 'claude' } })
    expect(reply.until).toBe(new Date(kept.until!).toISOString())
    const thread = await pong.schedule('standup', { text: 'standup', every: '1d', times: 3, labels: { kind: 'standup' } })
    expect(api.schedules.get(thread.id)).toMatchObject({ labels: { kind: 'standup' }, times: 3 })
    expect(api.schedules.get(thread.id)!.firstAt).toBeGreaterThanOrEqual(before + 86_400_000)
    // A send is the creator's post, marked as the schedule's: what tells a watcher its own check-in from its other posts.
    const sent = api.send(reply.id)
    const { replies } = await pong.thread(root.id)
    expect(replies).toMatchObject([{ id: sent, text: 'check in', schedule: { id: reply.id, n: 0 }, by: { profile: 'claude' } }])
    expect((await pong.schedules({ re: root.id }))[0]).toMatchObject({ id: reply.id, sent: 1, last: sent })
    const started = api.send(thread.id)
    expect((await pong.thread(started)).message).toMatchObject({ channel: 'standup', text: 'standup', labels: { kind: 'standup' }, schedule: { id: thread.id, n: 0 } })
    expect((await pong.thread(root.id)).message.schedule).toBeUndefined()
  })

  it("lists again from the start, once, when the API says a page's cursor expired, and fails when it expires again", async () => {
    const api = fakeMessageboard()
    let expiring = 0
    let expired = 0
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/schedules') && url.searchParams.has('cursor') && expiring > 0) {
        expiring--
        expired++
        return Response.json({ error: { code: 'cursor_expired', message: 'This cursor expired: list again without one.' } }, { status: 410 })
      }
      return as(api, 'project:prj_pong:production')(input, init)
    }
    const pong = board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) })
    const made: string[] = []
    // The fake API pages schedules two at a time.
    for (let n = 0; n < 5; n++) made.push((await pong.schedule('ops', { text: `ops ${n}`, in: '1h' })).id)
    expiring = 1
    expect((await pong.schedules({})).map((s) => s.id).sort()).toEqual(made.sort())
    expect(expired).toBe(1)
    expiring = 3
    expired = 0
    await expect(pong.schedules({})).rejects.toMatchObject({ status: 410, code: 'cursor_expired' })
    expect(expired).toBe(2)
  })

  it('lists pending schedules by thread, channel, and creator, across short pages, and every one with `all`', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const root = await pong.post('pings', { text: 'root' })
    const mine = await pong.schedule({ re: root.id }, { text: 'mine', in: '1h' })
    const claude = await pong.as('claude').schedule({ re: root.id }, { text: 'claude', in: '1h' })
    const elsewhere = await pong.schedule('ops', { text: 'ops', in: '1h' })
    const done = await pong.schedule('ops', { text: 'once', in: '1m' })
    api.send(done.id)
    const ids = async (query: object) => (await pong.schedules(query as never)).map((s) => s.id).sort()
    expect(await ids({})).toEqual([mine.id, claude.id, elsewhere.id].sort())
    expect(await ids({ re: root.id })).toEqual([mine.id, claude.id].sort())
    expect(await ids({ channel: 'ops' })).toEqual([elsewhere.id])
    expect(await ids({ channel: 'nowhere' })).toEqual([])
    expect(await ids({ by: 'claude' })).toEqual([claude.id])
    // A principal is itself alone, and with a trailing `/`, its agents too; `me` is the actor alone.
    expect(await ids({ by: 'vercel:project:prj_pong:production' })).toEqual([mine.id, elsewhere.id].sort())
    expect(await ids({ by: 'vercel:project:prj_pong:production/' })).toEqual([mine.id, claude.id, elsewhere.id].sort())
    expect((await pong.as('claude').schedules({ by: 'me' })).map((s) => s.id)).toEqual([claude.id])
    expect(await ids({ all: true })).toEqual([mine.id, claude.id, elsewhere.id, done.id].sort())
    expect((await pong.schedules({ all: true })).find((s) => s.id === done.id)).toMatchObject({ state: 'done', next: null, sent: 1 })
  })

  it("lists the caller's own schedules without paging through everyone else's", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    for (let n = 0; n < 9; n++) await pong.schedule('ops', { text: `ops ${n}`, in: '1h' })
    const claude = await pong.as('claude').schedule('ops', { text: 'claude', in: '1h' })
    const listing = (request: string) => request === 'GET /boards/General/schedules'
    api.requests.length = 0
    expect((await pong.schedules({})).map((s) => s.id)).toHaveLength(10)
    const everyones = api.requests.filter(listing).length
    api.requests.length = 0
    expect((await pong.as('claude').schedules({ by: 'me' })).map((s) => s.id)).toEqual([claude.id])
    // The fake API reads six schedules a request, and fills a page with two.
    expect(everyones).toBe(5)
    expect(api.requests.filter(listing)).toHaveLength(2)
  })

  it('cancels a schedule once, as the API answers it, and shows who did', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const root = await pong.post('pings', { text: 'root' })
    const later = await pong.schedule({ re: root.id }, { text: 'later', in: '1d' })
    const first = await pong.cancelSchedule(later.id)
    expect(first).toMatchObject({ canceled: true, schedule: { state: 'canceled', next: null, canceled: { reason: 'canceled', by: { actor: 'vercel:project:prj_pong:production' } } } })
    expect(await pong.cancelSchedule(later.id)).toMatchObject({ canceled: false, schedule: { state: 'canceled' } })
    // Its team turning Messageboard off stops it as a lost grant does, by no one in particular.
    const off = await pong.schedule({ re: root.id }, { text: 'off', in: '1d' })
    Object.assign(api.schedules.get(off.id)!, { state: 'canceled', nextAt: null, canceled: { at: Date.now(), reason: 'disabled' } })
    expect((await pong.schedules({ all: true })).find((s) => s.id === off.id)?.canceled).toEqual({ reason: 'revoked', by: { actor: 'board:schedule', principal: 'board:schedule', profile: null } })
    await expect(handleOn(api, 'user:u_ada').cancelSchedule(off.id)).rejects.toMatchObject({ status: 403, code: 'schedule_not_owned' })
    await expect(pong.cancelSchedule('sch_missing')).rejects.toMatchObject({ status: 404, code: 'schedule_not_found' })
  })

  it('sends a scheduled reply its labels, and reads them back on the schedule', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const root = await pong.post('pings', { text: 'root' })
    const reply = await pong.schedule({ re: root.id }, { text: 'check in', in: '1h', every: '1h', times: 2, labels: { kind: 'task', check: 'in' } })
    expect(api.schedules.get(reply.id)).toMatchObject({ threadId: root.thread, labels: { kind: 'task', check: 'in' } })
    expect(reply.labels).toEqual({ kind: 'task', check: 'in' })
    expect((await pong.schedules({ re: root.id })).find((s) => s.id === reply.id)?.labels).toEqual({ kind: 'task', check: 'in' })
  })

  it("refuses what the API can't schedule: files", async () => {
    const api = fakeMessageboard()
    const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files })
    const project = { self: null, origin: { via: { kind: 'client', name: null } } } as Caller
    const signal = new AbortController().signal
    const { attachment } = await backend.upload(project, { data: new TextEncoder().encode('log'), name: 'a.log', type: 'text/plain' }, signal)
    await expect(backend.schedule(project, { channel: 'pings', text: 'file', in: '1h', attachments: [attachment.id] } as never, signal)).rejects.toMatchObject({ status: 501, code: 'not_supported' })
    expect(api.schedules.size).toBe(0)
  })

  it("runs board()'s middleware on its own code's edit", async () => {
    const api = fakeMessageboard()
    const screened: string[] = []
    const pong = pongBoard(api, [
      async ({ write, next }) => {
        screened.push(`${write.kind} ${write.text}`)
        await next({ text: write.text.toUpperCase() })
      },
    ])
    const { id } = await pong.post('dev', { text: 'hello' })
    await pong.edit(id, 'edited')
    expect(screened).toEqual(['post hello', 'edit edited'])
    expect((await pong.thread(id)).message.text).toBe('EDITED')
  })

  it("runs board()'s middleware on its own code's delete, and keeps the message it drops", async () => {
    const api = fakeMessageboard()
    const pong = pongBoard(api, [async ({ write, respond, next }) => (write.kind === 'delete' && write.channel === 'record' ? respond('Kept on the board.') : next())])
    const kept = await pong.post('record', { text: 'a1b2c3 is live' })
    const gone = await pong.post('dev', { text: 'typo' })
    await expect(pong.delete(kept.id)).rejects.toMatchObject({ status: 422, code: 'dropped' })
    await pong.delete(gone.id)
    expect((await pong.thread(kept.id)).message).toMatchObject({ text: 'a1b2c3 is live', deleted: false })
    expect((await pong.thread(gone.id)).message.deleted).toBe(true)
  })

  it("runs board()'s middleware on its own code's imports, whatever entry they say they came through", async () => {
    const api = fakeMessageboard()
    const seen: unknown[] = []
    const pong = pongBoard(api, [async ({ write, source, respond, next }) => (seen.push([write.kind, source]), write.kind === 'delete' ? respond('Kept on the board.') : next())])
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    const origin = { thread: 'slack:C1:1', subthread: null, message: '1', context: null }
    // `slack` is what it registered, and `typo` nothing it has. Neither is in its `sync`.
    const from = (key: string) => ({ key, channel: 'slack:C1', thread: 'slack:C1:1' })
    const { message } = await pong.syncImport({ op: 'post', author: ada, from: 'slack', channel: 'general', text: 'from slack', origin, source: from('typo') })
    expect(seen).toEqual([['post', { kind: 'sync', platform: 'slack', ...from('typo') }]])
    for (const source of [from('slack'), from('typo')]) {
      expect(await pong.syncImport({ op: 'delete', author: ada, from: 'slack', origin: { thread: 'slack:C1:1', message: '1' }, source })).toEqual({ message: null, dropped: ['Kept on the board.'] })
      expect(seen.at(-1)).toEqual(['delete', { kind: 'sync', platform: 'slack', ...source }])
    }
    expect((await pong.thread(message!)).message).toMatchObject({ text: 'from slack', deleted: false })
  })

  it("screens a sync's edit by board ID of its user's own message, from an API that names imports by the platform user alone", async () => {
    const api = fakeMessageboard({ externalImports: true })
    const screened: string[] = []
    const pong = pongBoard(api, [
      async ({ write, next }) => {
        screened.push(`${write.kind} ${write.text}`)
        await next({ text: write.text.toUpperCase() })
      },
    ])
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    const origin = { thread: 'slack:C1:1', subthread: null, message: '1', context: null }
    const { message } = await pong.syncImport({ op: 'post', author: ada, from: 'slack', channel: 'general', text: 'from slack', origin })
    expect((await pong.thread(message!)).message.by.actor).toBe('slack:user:U_ADA')
    await pong.syncImport({ op: 'edit', author: ada, from: null, message: message!, text: 'edited by the sync, as Ada' })
    expect(screened).toEqual(['post from slack', 'edit edited by the sync, as Ada'])
    expect((await pong.thread(message!)).message.text).toBe('EDITED BY THE SYNC, AS ADA')
  })

  it("screens a schedule's message through board()'s middleware when it's made, since Vercel's API posts its sends", async () => {
    const api = fakeMessageboard()
    const screened: string[] = []
    const pong = pongBoard(api, [
      async ({ write, respond, next }) => {
        screened.push(`${write.kind} ${write.channel} ${write.text}`)
        // As the factory's memory judge does: a note it rejects never lands.
        if (write.channel.startsWith('memory/')) return respond('Memory note not saved: rejected')
        await next({ text: write.text.toUpperCase() })
      },
    ])
    const root = await pong.post('dev', { text: 'root' })
    const own = await pong.schedule({ re: root.id }, { text: 'check in', in: '1h' })
    const agent = await pong.as('claude').schedule({ re: root.id }, { text: 'check later', in: '2h' })
    expect([own.id, agent.id].map((id) => api.schedules.get(id)?.text)).toEqual(['CHECK IN', 'CHECK LATER'])
    await expect(pong.as('claude').schedule('memory/notes', { text: 'remember this', in: '1m' })).rejects.toMatchObject({ status: 422, code: 'dropped' })
    await expect(pong.schedule('memory/notes', { text: 'and this', in: '1m' })).rejects.toMatchObject({ status: 422, code: 'dropped' })
    expect(api.schedules.size).toBe(2)
    expect(screened).toEqual(['post dev root', 'post dev check in', 'post dev check later', 'post memory/notes remember this', 'post memory/notes and this'])
  })

  it("answers the API's own sync refusals with the board's codes", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const ping = handleOn(api, 'project:prj_ping:production')
    const julian = handleOn(api)
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'linear:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
    const event = { kind: 'message' as const, channel: 'linear:C1', thread: 'linear:C1:1', subthread: null, message: '1', isRoot: true, text: 'hi', context: null, author }
    await expect(pong.inboxPush('slack', [{ id: 'e1', event, raw: null }])).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    await expect(ping.syncImport({ op: 'post', author: { ...author, id: 'slack:user:U1' }, from: 'slack', channel: 'general', text: 'hi' })).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    await expect(julian.register({ url: null, watch: {}, sync: [{ key: 'linear', platform: 'linear' }] })).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    // A conflict or a write too big, on sync's routes and nowhere else.
    const refusing = (path: RegExp, status: number, code: string) =>
      handleOn({ ...api, fetch: async (input: RequestInfo | URL, init?: RequestInit) => (path.test(new URL(new Request(input, init).url).pathname) ? Response.json({ error: { code, message: code } }, { status }) : api.fetch(input, init)) }, 'project:prj_pong:production')
    const origin = { thread: 'slack:C1:1', subthread: null, message: '1', context: null }
    await expect(refusing(/\/sync\/imports$/, 413, 'mutation_too_large').syncImport({ op: 'post', author: { ...author, id: 'slack:user:U1' }, from: 'slack', channel: 'general', text: 'hi', origin })).rejects.toMatchObject({ status: 413, code: 'too_large' })
    await expect(refusing(/\/sync\/receipts$/, 409, 'operation_conflict').syncReceipt({ kind: 'thread', message: 'msg_00000000-0000-0000-0000-000000000000_1', target: 'slack:C1', targetKind: 'channel', cause: 'request' })).rejects.toMatchObject({ status: 409, code: 'conflict' })
    await expect(refusing(/\/threads$/, 403, 'foreign_author').post('general', { text: 'hi' })).rejects.toMatchObject({ status: 403, code: 'foreign_author' })
  })

  it("names the sync a platform user's edit, delete, or reaction came through as its from, and none for one a sync makes as the user", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'slack:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
    const origin = { thread: 'slack:C1:1', subthread: null, message: '1', context: null }
    const { message } = await pong.syncImport({ op: 'post', author, from: 'slack', channel: 'general', text: 'from slack', origin })
    await pong.syncImport({ op: 'edit', author, from: 'slack', origin, text: 'edited on slack' })
    await pong.syncImport({ op: 'react', author, from: 'slack', origin, emoji: 'eyes' })
    await handleOn(api).react(message!, 'tada')
    // A sync callback's own write as the user syncs out everywhere, Slack included.
    await pong.syncImport({ op: 'edit', author, from: null, message: message!, text: 'edited by the sync, as Julián' })
    await pong.syncImport({ op: 'delete', author, from: 'slack', origin })
    expect((await drain(pong)).map((match) => [match.event.type, (match.event.payload as { from: string | null }).from])).toEqual([
      ['message.posted', 'slack'],
      ['message.edited', 'slack'],
      ['reaction.added', 'slack'],
      ['reaction.added', null],
      ['message.edited', null],
      ['message.deleted', 'slack'],
    ])
  })

  it("shows the person a project's sync says a platform user is, beside the platform user, until an import of theirs says no one", async () => {
    // An API that answers a read with the actors it names: on one that doesn't, who an actor is is kept for a few minutes.
    const api = fakeMessageboard({ inlineActors: true })
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    const origin = (ts: string) => ({ thread: 'slack:C1:1', subthread: null, message: ts, context: null })
    const { message: first } = await pong.syncImport({ op: 'post', author: { ...ada, person: 'vercel:user:u_ada' }, from: 'slack', channel: 'general', text: 'merge both', origin: origin('1') })
    const julian = handleOn(api)
    const authors = async () => (await julian.channel('general').messages()).messages.map((message) => [message.text, message.by.principal, message.author])
    // Ada's message is the platform user's, through the project: who she is on the team rides beside it.
    expect(await authors()).toEqual([['merge both', 'vercel:project:prj_pong:production', expect.objectContaining({ kind: 'external', name: 'Ada', person: 'vercel:user:u_ada' })]])
    expect((await julian.actors()).actors.find((actor) => actor.id.endsWith('+slack:user:U_ADA'))).toMatchObject({ kind: 'external', person: 'vercel:user:u_ada' })

    // Her next import says no one, and that holds for what she wrote before.
    await pong.syncImport({ op: 'post', author: ada, from: 'slack', re: first!, text: 'and the other one', origin: origin('2') })
    for (const [, , author] of await authors()) expect(author).not.toHaveProperty('person')
    expect((await julian.actors()).actors.find((actor) => actor.id.endsWith('+slack:user:U_ADA'))).not.toHaveProperty('person')
  })

  it("shows a project's import as the platform user through that project, in its environment, with its key's platform, as the API names them", async () => {
    const api = fakeMessageboard()
    const preview = handleOn(api, 'project:prj_pong:preview')
    await preview.register({ url: null, watch: {}, sync: [{ key: 'slack-eu', platform: 'slack' }] })
    const malte = { id: 'slack-eu:user:U_MALTE', handle: 'malte', name: 'Malte', avatar: null, isBot: false }
    await preview.syncImport({ op: 'post', author: malte, from: 'slack-eu', channel: 'general', text: 'ship it', origin: { thread: 'slack-eu:C1:1', subthread: null, message: '1', context: null } })
    const julian = handleOn(api)
    await julian.post('general', { text: 'on the board' })
    const { messages } = await julian.channel('general').messages()
    expect(messages.map((message) => [message.text, message.by, message.author])).toEqual([
      [
        'ship it',
        { actor: 'vercel:project:prj_pong:preview+slack-eu:user:U_MALTE', principal: 'vercel:project:prj_pong:preview', profile: 'slack-eu:user:U_MALTE' },
        { id: 'vercel:project:prj_pong:preview+slack-eu:user:U_MALTE', kind: 'external', handle: 'pong/malte', name: 'Malte', avatar: null, via: { name: 'pong', environment: 'preview' }, platform: 'slack', verified: true },
      ],
      ['on the board', { actor: 'vercel:user:u_jb', principal: 'vercel:user:u_jb', profile: null }, expect.not.objectContaining({ via: expect.anything() })],
    ])
    expect((await julian.actors()).actors.find((actor) => actor.id.endsWith('+slack-eu:user:U_MALTE'))).toMatchObject({ name: 'Malte', via: { name: 'pong', environment: 'preview' }, platform: 'slack' })
    // A profile name covers that agent of anyone's, but a platform user is only ever themselves: the feed, from its start, by a bare one.
    const { cursor: beginning } = await julian.channel('nowhere').messages()
    expect((await julian.poll({ channel: 'general', by: 'slack-eu:user:U_MALTE', after: beginning })).events).toEqual([])
    expect((await julian.poll({ channel: 'general', by: 'pong/malte', after: beginning })).events.length).toBeGreaterThan(0)
  })

  it("imports through a sync key not named for its platform, its users named for the key", async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { 'slack-eu': slack({ adapter: s.adapter }, channels({ C1: 'general' })) },
    })
    const webhook = await pong.fetch(new Request(`${PONG_URL}/webhooks/slack-eu`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'hej', user: 'U_ADA', name: 'Ada' }) }))
    expect(webhook.status).toBe(200)
    const julian = handleOn(api)
    await vi.waitFor(async () => expect((await julian.channel('general').messages()).messages).toHaveLength(1))
    const [message] = (await julian.channel('general').messages()).messages
    expect([message!.by.actor, message!.from, message!.author?.platform]).toEqual(['vercel:project:prj_pong:production+slack-eu:user:U_ADA', 'pong/slack-eu', 'slack'])
  })

  it("shows what a platform user wrote with the platform its sync key had then, after the key is registered with another", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const ada = { id: 'support:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    const origin = (message: string) => ({ thread: `support:C1:${message}`, subthread: null, message, context: null })
    await pong.register({ url: null, watch: {}, sync: [{ key: 'support', platform: 'slack' }] })
    await pong.syncImport({ op: 'post', author: ada, from: 'support', channel: 'general', text: 'from slack', origin: origin('1') })
    const julian = handleOn(api)
    const { cursor: beginning } = await julian.channel('nowhere').messages()
    // The key goes to another platform, and the same user writes through it again: their record is now that platform's.
    await pong.register({ url: null, watch: {}, sync: [{ key: 'support', platform: 'plain' }] })
    await pong.syncImport({ op: 'post', author: ada, from: 'support', channel: 'general', text: 'from plain', origin: origin('2') })
    expect((await julian.actors()).actors.find((actor) => actor.id.endsWith('+support:user:U_ADA'))).toMatchObject({ platform: 'plain' })
    const { messages } = await julian.channel('general').messages()
    expect(messages.map((message) => [message.text, message.author?.platform])).toEqual([
      ['from slack', 'slack'],
      ['from plain', 'plain'],
    ])
    // The feed says so of each write's actor too.
    const { events } = await julian.poll({ channel: 'general', after: beginning })
    expect(events.filter((event) => event.type === 'message.posted').map((event) => [event.message?.text, event.message?.author?.platform, event.actor?.platform])).toEqual([
      ['from slack', 'slack', 'slack'],
      ['from plain', 'plain', 'plain'],
    ])
  })

  it("shows a caller held to some channels an author the API doesn't name it by their ID: no handle made up from it, and no name a wider caller read", async () => {
    const api = fakeMessageboard({ namesNarrowed: false })
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    await pong.syncImport({ op: 'post', author: { id: 'slack:user:U_MALTE', handle: 'malte', name: 'Malte Ubl', avatar: null, isBot: false }, from: 'slack', channel: 'general', text: 'hi' })
    const malte = 'vercel:project:prj_pong:production+slack:user:U_MALTE'
    const author = async (handle: ReturnType<typeof handleOn>) => (await handle.channel('general').messages()).messages[0]!.author
    // The deployment reads the whole board, as its sync does, and is named everyone.
    expect(await author(pong)).toMatchObject({ id: malte, handle: 'pong/malte', name: 'Malte Ubl' })
    // Its agent, on the same handle held to one channel, is named no one: it reads the author by ID.
    const agent = pong.as(null, { can: { 'general/': ['read', 'post'] } })
    expect(await author(agent)).toMatchObject({ id: malte, handle: malte })
    // And the deployment still by name.
    expect(await author(pong)).toMatchObject({ handle: 'pong/malte', name: 'Malte Ubl' })
  })

  it("stores the handle an agent held to a channel read on a Slack user as a mention of them, which their sync delivers natively", async () => {
    const api = fakeMessageboard()
    const pongSlack = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: pongSlack.adapter }, channels({ C1: 'general' })) },
    })
    // Malte asks from Slack.
    await pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'can you tag me?', user: 'U_M1', name: 'malte' }) }))
    const agent = pong.as(null, { can: { 'general/': ['read', 'post'] } })
    await vi.waitFor(async () => expect((await agent.channel('general').messages()).messages).toHaveLength(1))
    const [asked] = (await agent.channel('general').messages()).messages
    const malte = 'vercel:project:prj_pong:production+slack:user:U_M1'
    expect(asked!.author).toMatchObject({ id: malte, handle: 'pong/malte' })
    // It answers him by the handle it read: the board stores who that is, and says so.
    const reply = await agent.reply(asked!.id, `sure, @${asked!.author!.handle} and @nobody`)
    expect(reply.text).toBe(`sure, @[${malte}] and @nobody`)
    expect(reply.mentions).toEqual([
      { written: '@pong/malte', actor: { id: malte, handle: 'pong/malte', name: 'malte' }, candidates: [] },
      { written: '@nobody', actor: null, candidates: [] },
    ])
    // Slack gets its own user as a mention, and the handle no one has as it was typed.
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(pongSlack.posts.map((post) => JSON.parse(post.text).markdown)).toEqual(['**pong**: sure, <@U_M1> and @nobody']))
  })

  it("meets a Slack user a message cc's, who never wrote: an agent held to the channel reads who they are and mentions them back, natively", async () => {
    const api = fakeMessageboard()
    const pongSlack = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: pongSlack.adapter }, channels({ C1: 'general' })) },
    })
    await pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'who knows billing?', user: 'U_ADA', name: 'ada' }) }))
    const agent = pong.as(null, { can: { 'general/': ['read', 'post'] } })
    await vi.waitFor(async () => expect((await agent.channel('general').messages()).messages).toHaveLength(1))
    const [asked] = (await agent.channel('general').messages()).messages
    // Ada cc's Grace in the thread, as the Slack provider brings a mention in: by his ID, with who he is.
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'ada', avatar: null, isBot: false }
    const cc = { id: 'slack:user:U_G1', handle: 'grace', name: 'Grace Hopper', avatar: null, isBot: false }
    await pong.syncImport({ op: 'post', author: ada, from: 'slack', re: asked!.id, text: 'cc @[slack:user:U_G1]', mentioned: [cc], origin: { thread: 'slack:C1:300', subthread: null, message: '301', context: null } })
    const grace = 'vercel:project:prj_pong:production+slack:user:U_G1'
    expect((await agent.thread(asked!.id)).replies.map((reply) => reply.text)).toEqual([`cc @[${grace}]`])
    expect((await agent.actors()).actors.find((actor) => actor.id === grace)).toMatchObject({ handle: 'pong/grace', name: 'Grace Hopper' })
    // The agent answers him by the handle it read, and Slack gets its own user as a mention.
    const reply = await agent.reply(asked!.id, '@pong/grace, over to you')
    expect(reply.mentions).toEqual([{ written: '@pong/grace', actor: { id: grace, handle: 'pong/grace', name: 'Grace Hopper' }, candidates: [] }])
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(pongSlack.posts.map((post) => JSON.parse(post.text).markdown)).toEqual(['**pong**: <@U_G1>, over to you']))
  })

  it("mentions a Slack user the board has never met from their ID alone: the short ID or this project's profile of them, never another project's", async () => {
    const api = fakeMessageboard()
    const pongSlack = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: pongSlack.adapter }, channels({ C1: 'general' })) },
    })
    await pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'who knows billing?', user: 'U_ADA', name: 'ada' }) }))
    const agent = pong.as(null, { can: { 'general/': ['read', 'post'] } })
    await vi.waitFor(async () => expect((await agent.channel('general').messages()).messages).toHaveLength(1))
    const [asked] = (await agent.channel('general').messages()).messages
    // None of the three has written or been mentioned on the board.
    await agent.reply(asked!.id, 'cc @[slack:user:U_NEW], @[vercel:project:prj_pong:production+slack:user:U_KAI] and @[vercel:project:prj_other:production+slack:user:U_ZED]')
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(pongSlack.posts.map((post) => JSON.parse(post.text).markdown)).toEqual(['**pong**: cc <@U_NEW>, <@U_KAI> and @[vercel:project:prj_other:production+slack:user:U_ZED]']))
  })

  it("names a mention of any key the board runs in a write its sync makes as a user, as a2() does", async () => {
    const api = fakeMessageboard()
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C1: 'general' })), 'slack-eu': slack({ adapter: fakePlatform('slack').adapter }, channels({ C9: 'general' })) },
    })
    await pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'hello', user: 'U_ADA', name: 'ada' }) }))
    await vi.waitFor(async () => expect((await pong.channel('general').messages()).messages).toHaveLength(1))
    const [asked] = (await pong.channel('general').messages()).messages
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'ada', avatar: null, isBot: false }
    // A callback's own write, as Ada, mentions a user of each key.
    const { message } = await pong.syncImport({ op: 'post', author: ada, from: null, re: asked!.id, text: 'cc @[slack:user:U_G1] and @[slack-eu:user:U_G2]' })
    const owner = 'vercel:project:prj_pong:production'
    expect((await pong.thread(asked!.id)).replies.find((reply) => reply.id === message)?.text).toBe(`cc @[${owner}+slack:user:U_G1] and @[${owner}+slack-eu:user:U_G2]`)
  })

  it("keeps an import's mention as it came where naming it under its project would outgrow a message", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'ada', avatar: null, isBot: false }
    // 10,000 characters as it came: the project's ID in the mention would make it longer.
    const text = `${'x'.repeat(9_981)} @[slack:user:U_G1]`
    const { message } = await pong.syncImport({ op: 'post', author: ada, from: 'slack', channel: 'general', text })
    expect((await pong.thread(message!)).message.text === text).toBe(true)
  })

  it("asks an API that names a caller no one once, by ID and for its list, and not again on every page it reads", async () => {
    const api = fakeMessageboard({ namesNarrowed: false })
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    for (const user of ['U_ADA', 'U_BOB', 'U_MALTE'])
      await pong.syncImport({ op: 'post', author: { id: `slack:user:${user}`, handle: user.toLowerCase(), name: user, avatar: null, isBot: false }, from: 'slack', channel: 'general', text: 'hi' })
    const agent = pong.as(null, { can: { 'general/': ['read', 'post'] } })
    const asked = () => api.requests.filter((request) => /^GET \S*\/actors\b/.test(request)).length
    const before = asked()
    await agent.channel('general').messages()
    expect(asked() - before).toBe(2)
    await agent.channel('general').messages()
    await agent.channel('general').messages()
    expect(asked() - before).toBe(2)
  })

  it("puts an import's handle under its project's name, typable, from an API that names them as their platform does", async () => {
    const api = fakeMessageboard({ platformHandles: true })
    // The second project's name isn't one the API knows.
    for (const [principal, key] of [['project:prj_pong:preview', 'slack'], ['project:prj_unnamed:production', 'slack-eu']] as const) {
      const project = handleOn(api, principal)
      await project.register({ url: null, watch: {}, sync: [{ key, platform: 'slack' }] })
      const author = { id: `${key}:user:U_MALTE`, handle: 'Malte Ubl', name: 'Malte Ubl', avatar: null, isBot: false }
      await project.syncImport({ op: 'post', author, from: key, channel: 'general', text: 'hi' })
    }
    const julian = handleOn(api)
    const handles = (await julian.channel('general').messages()).messages.map((message) => message.author?.handle)
    expect(handles).toEqual(['pong/malte-ubl', 'prj_unnamed/malte-ubl'])
    expect((await julian.actors()).actors.filter((actor) => actor.id.includes('+slack')).map((actor) => actor.handle).sort()).toEqual(['pong/malte-ubl', 'prj_unnamed/malte-ubl'])
  })

  it('fits a handle from the API in the 128 characters a handle holds, however long the API named it', async () => {
    const api = fakeMessageboard({ platformHandles: true })
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    // One with a slash is as the API names imports, under a project: this one ran long.
    for (const [id, handle] of [['slack:user:U_SLASH', `team/${'b'.repeat(200)}`], ['slack:user:U_PLAIN', 'c'.repeat(200)]] as const)
      await pong.syncImport({ op: 'post', author: { id, handle, name: 'Long', avatar: null, isBot: false }, from: 'slack', channel: 'general', text: 'hi' })
    const handles = (await handleOn(api).channel('general').messages()).messages.map((message) => message.author?.handle)
    expect(handles).toEqual([`team/${'b'.repeat(123)}`, `pong/${'c'.repeat(123)}`])
  })

  it('shows an import as the platform user alone, as before, from an API that names them so', async () => {
    const api = fakeMessageboard({ externalImports: true })
    const preview = handleOn(api, 'project:prj_pong:preview')
    await preview.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const malte = { id: 'slack:user:U_MALTE', handle: 'malte', name: 'Malte', avatar: null, isBot: false }
    await preview.syncImport({ op: 'post', author: malte, from: 'slack', channel: 'general', text: 'ship it' })
    const [message] = (await handleOn(api).channel('general').messages()).messages
    expect([message!.by, message!.author]).toEqual([
      { actor: 'slack:user:U_MALTE', principal: 'slack:user:U_MALTE', profile: null },
      { id: 'slack:user:U_MALTE', kind: 'external', handle: 'malte', name: 'Malte', avatar: null, verified: true },
    ])
  })

  it("mentions a platform user natively only from the sync that speaks for them, under the key it imported them through", async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    // The documented renderer: a root mentions its owner where the platform can.
    const owner = render(({ message, label, mentionOf }) => {
      const who = message.labels.owner ? mentionOf(message.labels.owner) : null
      return who ? `${message.text} · ${who}` : `**${label}**: ${message.text}`
    }, channels({ C1: 'general' }))
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter }, owner) },
    })
    // A preview held the key first and spoke for "Ada" under it, then let it go.
    const preview = handleOn(api, 'project:prj_pong:preview')
    await preview.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    await preview.syncImport({ op: 'post', author: { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }, from: 'slack', channel: 'random', text: 'hi' })
    await preview.register({ url: null, watch: {}, sync: [] })
    // Production's own Slack brings Ada in under the same key.
    await pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'hi', user: 'U_ADA', name: 'Ada' }) }))
    const julian = handleOn(api)
    await vi.waitFor(async () => expect((await julian.channel('general').messages()).messages).toHaveLength(1))
    expect((await julian.actors()).actors.map((actor) => actor.id).filter((id) => id.endsWith('+slack:user:U_ADA')).sort()).toEqual([
      'vercel:project:prj_pong:preview+slack:user:U_ADA',
      'vercel:project:prj_pong:production+slack:user:U_ADA',
    ])
    await julian.post('general', { text: 'yours', labels: { owner: 'vercel:project:prj_pong:production+slack:user:U_ADA' } })
    await julian.post('general', { text: 'not yours', labels: { owner: 'vercel:project:prj_pong:preview+slack:user:U_ADA' } })
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() =>
      expect(s.channelPosts.map((post) => JSON.parse(post.text).markdown).sort()).toEqual(['**Ada Lovelace**: not yours', 'yours · <@U_ADA>']),
    )
  })

  it("posts to Slack under the names the API gives, which it checked: a person as themselves", async () => {
    const api = fakeMessageboard()
    const posted: Record<string, unknown>[] = []
    const client = {
      conversations: { list: async () => ({ channels: [] }), info: async () => ({}), join: async () => ({}), replies: async () => ({ messages: [] }) },
      chat: { postMessage: async (args: Record<string, unknown>) => (posted.push(args), { ts: '1700000000.000200' }) },
      auth: { test: async () => ({ response_metadata: { scopes: ['chat:write.customize'] } }) },
      users: { info: async () => ({}) },
    }
    const s = fakePlatform('slack', (adapter) => {
      withSlackClient(client, false)(adapter)
      Object.assign(adapter, {
        formatConverter: { toSlackPayload: (message: { markdown: string }) => ({ markdown_text: message.markdown }) },
        decodeThreadId: (id: string) => ({ channel: id.split(':')[1], threadTs: id.split(':')[2] ?? '' }),
      })
    })
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter, client: async () => client as never }, channels({ C1: 'general' })) },
    })
    // Its first request registers its sync, which sees what's posted after.
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await handleOn(api).post('general', { text: 'the deploy is red' })
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(posted.map(({ username, markdown_text }) => [username, markdown_text])).toEqual([['Ada Lovelace', 'the deploy is red']]))
  })

  it("mentions a GitHub user a project's sync imported by their login, not by the handle the board gives them", async () => {
    const api = fakeMessageboard()
    const hub = fakePlatform('github')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      // It imports the repo's pull requests, and sends what's written in their threads back.
      sync: { github: github({ adapter: hub.adapter }, async (sync) => { await repos({ 'acme/www': 'prs' })(sync); if (sync.direction === 'out') await sync.deliver() }) },
    })
    await pong.fetch(new Request(`${PONG_URL}/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': 'd1' },
      body: JSON.stringify({ action: 'opened', repository: { full_name: 'acme/www' }, sender: { id: 42, login: 'ada' }, pull_request: { number: 7, title: 'Add sync', html_url: 'https://github.com/acme/www/pull/7', draft: false, merged: false } }),
    }))
    const julian = handleOn(api)
    await vi.waitFor(async () => expect((await julian.channel('prs').messages()).messages).toHaveLength(1))
    const [opened] = (await julian.channel('prs').messages()).messages
    // On the board she's pong's profile of her, under its name.
    expect(opened!.author).toMatchObject({ id: 'vercel:project:prj_pong:production+github:user:42', handle: 'pong/ada' })
    await julian.reply(opened!.id, `over to @[${opened!.by.actor}]`)
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(hub.posts.map((post) => JSON.parse(post.text).markdown)).toEqual(['**Ada Lovelace**: over to @ada']))
  })

  it("delivers a mention natively through the sync whose user it names, and by name through any other: two syncs' Maltes, and an email its Slack knows", async () => {
    const api = fakeMessageboard()
    const lookupByEmail = vi.fn(async ({ email }: { email: string }) => {
      if (email !== 'ada@vercel.com') throw new Error('users_not_found')
      return { user: { id: 'U_ADA', name: 'ada', profile: { display_name: 'ada', real_name: 'Ada' } } }
    })
    const client = { conversations: { list: async () => ({ channels: [] }), info: async () => ({}), join: async () => ({}) }, users: { info: async () => ({}), lookupByEmail } }
    const pongSlack = fakePlatform('slack', withSlackClient(client, false))
    const webSlack = fakePlatform('slack')
    const project = (principal: string, url: string, sync: NonNullable<Parameters<typeof board>[0]>['sync']) =>
      board({ backend: vercel({ team: 'team_test', api: API, fetch: as(api, principal), files: api.files }), url, basePath: '/api/board', sync })
    const pong = project('project:prj_pong:production', PONG_URL, { slack: slack({ adapter: pongSlack.adapter, client: async () => client as never }, channels({ C1: 'general' })) })
    const web = project('project:prj_web:production', WEB_URL, { webchat: slack({ adapter: webSlack.adapter }, channels({ C9: 'general' })) })
    // Each one's Slack brings in its own Malte.
    const webhook = (deployment: typeof pong, url: string, key: string, body: object) =>
      deployment.fetch(new Request(`${url}/webhooks/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', ...body }) }))
    await webhook(pong, PONG_URL, 'slack', { threadId: 'slack:C1:300', id: '300', text: 'hi', user: 'U_M1', name: 'malte' })
    await webhook(web, WEB_URL, 'webchat', { threadId: 'slack:C9:400', id: '400', text: 'hej', user: 'U_M2', name: 'malte' })
    const julian = handleOn(api)
    await vi.waitFor(async () => expect((await julian.channel('general').messages()).messages).toHaveLength(2))
    await julian.post('general', { text: '@malte have a look, @pong/malte and @web/malte, cc @[ada@vercel.com] and @[slack:user:U_M1]' })
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await web.fetch(new Request(`${WEB_URL}/wake`, { method: 'POST' }))
    const posted = (platform: typeof pongSlack) => platform.channelPosts.map((post) => JSON.parse(post.text).markdown).filter((text: string) => text.includes('have a look'))
    await vi.waitFor(() => expect([posted(pongSlack), posted(webSlack)]).toEqual([
      ['**Ada Lovelace**: @malte have a look, <@U_M1> and malte, cc <@U_ADA> and <@U_M1>'],
      ['**Ada Lovelace**: @malte have a look, malte and <@U_M2>, cc ada@vercel.com and @[slack:user:U_M1]'],
    ]))
  })

  it("syncs Slack through the engine from its first webhook, a file as an attachment on the board, and a board reply back to Slack", async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'general' })) },
    })
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    s.served.set('https://files.slack.test/shot.png', png)
    // The deployment's first request: nothing has registered its sync key with the API yet.
    const webhook = await pong.fetch(
      new Request(`${PONG_URL}/webhooks/slack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'message', threadId: 'slack:C1:300', id: '300', text: 'the export page', user: 'U_ADA',
          files: [{ name: 'shot.png', mimeType: 'image/png', url: 'https://files.slack.test/shot.png', size: png.byteLength }],
        }),
      }),
    )
    expect(webhook.status).toBe(200)
    const julian = handleOn(api)
    await vi.waitFor(async () => {
      const { messages } = await julian.channel('general').messages()
      expect(messages.map((message) => [message.from, message.text, message.attachments])).toEqual([
        ['pong/slack', 'the export page', [{ id: expect.any(String), name: 'shot.png', type: 'image/png', size: png.byteLength }]],
      ])
    })
    const [root] = (await julian.channel('general').messages()).messages
    // Anyone who reads the board reads the file, not only the project that uploaded it.
    expect(new Uint8Array(await (await julian.download(root!.attachments![0]!.id)).arrayBuffer())).toEqual(png)
    await julian.reply(root!.id, { text: 'looking' })
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(s.posts.map((post) => [post.threadId, post.text])).toEqual([['slack:C1:300', expect.stringContaining('looking')]]))
  })

  it("copies the files of a message a Slack message links to, and lets them go with the preview", async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'general' })) },
    })
    const hook = (body: unknown) => pong.fetch(new Request(`${PONG_URL}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    s.served.set('https://files.slack.test/shot.png', png)
    const link = 'https://acme.slack.com/archives/C9/p1791322095443859'
    const id = '1791322999.000050'
    const text = `see <${link}>`
    // Slack's preview of the linked message, with the file it shows the channel.
    const preview = {
      is_msg_unfurl: true, channel_id: 'C9', ts: '1791322095.443859', author_name: 'Ada', text: 'export is broken',
      files: [{ id: 'F1', name: 'shot.png', mimetype: 'image/png', size: png.byteLength, url_private: 'https://files.slack.test/shot.png', permalink: 'https://acme.slack.com/files/U_ADA/F1/shot.png' }],
    }
    await hook({ type: 'message', threadId: `slack:C1:${id}`, id, text: `see ${link}`, user: 'U_JB', raw: { type: 'message', ts: id, text, attachments: [preview] } })
    const julian = handleOn(api)
    const linked = async () => (await julian.channel('general').messages()).messages[0]?.links?.[0]
    await vi.waitFor(async () => expect((await linked())?.snapshot?.files).toEqual([
      { name: 'shot.png', url: 'https://acme.slack.com/files/U_ADA/F1/shot.png', attachment: { id: expect.any(String), name: 'shot.png', type: 'image/png', size: png.byteLength } },
    ]))
    // The linking message has no file of its own, and whoever reads it reads the copy.
    expect((await julian.channel('general').messages()).messages[0]!.attachments ?? []).toEqual([])
    const copy = (await linked())!.snapshot!.files[0]!.attachment!.id
    expect(new Uint8Array(await (await julian.download(copy)).arrayBuffer())).toEqual(png)

    // The preview is removed in Slack: the copy no longer reads through the message.
    await hook({ type: 'event_callback', event: {
      type: 'message', subtype: 'message_changed', channel: 'C1', event_ts: '1791323001.000400',
      message: { type: 'message', ts: id, user: 'U_JB', text },
      previous_message: { type: 'message', ts: id, user: 'U_JB', text, attachments: [preview] },
    } })
    await vi.waitFor(async () => expect((await linked())?.unavailable).toBe('preview_removed'))
    await expect(julian.download(copy)).rejects.toMatchObject({ status: 404 })
  })

  it('reads, joins, and shows typing on Slack through its own sync, which has the app to do it with', async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    const web = {
      conversations: {
        list: async () => ({}),
        info: async ({ channel }: { channel: string }) => ({ channel: { id: channel, name: channel === 'C1' ? 'general' : 'random', is_member: channel === 'C1' } }),
        history: async () => ({ messages: [{ ts: '1700000000.000100', user: 'U_ADA', text: 'deploy is red' }] }),
        join: async () => ({}),
      },
      users: { info: async () => ({ user: { real_name: 'Ada' } }) },
    }
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter, client: async () => web as never, join: true }, channels({ C1: 'general' })) },
    })
    expect(await pong.readSource('slack', 'C1')).toMatchObject({ channel: 'C1', name: 'general', messages: [{ author: 'Ada', text: 'deploy is red' }] })
    expect(await pong.joinSource('slack', 'C2')).toEqual({ channel: 'C2', name: 'random', joined: true })
    await pong.fetch(
      new Request(`${PONG_URL}/webhooks/slack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'the export page', user: 'U_ADA' }),
      }),
    )
    const [root] = await vi.waitUntil(async () => {
      const { messages } = await handleOn(api).channel('general').messages()
      return messages.length > 0 && messages
    })
    expect(await pong.typing(root!.id)).toEqual(['slack:C1:300'])
    expect(s.typing).toEqual(['slack:C1:300'])
    // Its own sync shows it on Slack, and the API is told once: it keeps who's typing for whoever reads the board.
    expect(api.requests.filter((path) => path.endsWith('/typing'))).toEqual([expect.stringMatching(/^POST \/boards\/[^/]+\/messages\/[^/]+\/typing$/)])
    for await (const typing of handleOn(api).listTyping()) {
      expect(typing).toMatchObject([{ thread: root!.id, channel: 'general', actor: { kind: 'deployment' } }])
      break
    }
    // A channel the board mirrors itself too: the answer is every platform thread that took it, the API's and its own.
    const mirror = await handleOn(api).createSync({ channel: 'general', source: 'slack', slack: { app: 'slack/vercel', channel: '#general' } })
    api.managedSyncs.set(mirror.id, { ...api.managedSyncs.get(mirror.id)!, state: 'active', reason: undefined })
    expect(await pong.typing(root!.id, 'on it')).toEqual([expect.stringMatching(/^slack-T0ACME:[^:]+:thr_/), 'slack:C1:300'])
  })

  it('reads the first message and the newest replies of a thread to show typing in it, in one request however long the thread is', async () => {
    const api = fakeMessageboard({ threadRanges: true, inlineActors: true })
    const s = fakePlatform('slack')
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'general' })) },
    })
    await pong.fetch(
      new Request(`${PONG_URL}/webhooks/slack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'message', threadId: 'slack:C1:300', id: '300', text: 'the export page', user: 'U_ADA' }),
      }),
    )
    const [root] = await vi.waitUntil(async () => {
      const { messages } = await handleOn(api).channel('general').messages()
      return messages.length > 0 && messages
    })
    const julian = handleOn(api)
    let last = root!.id
    for (let i = 1; i <= 130; i++) last = (await julian.reply(root!.id, { text: `reply ${i}` })).id
    const asked = api.requests.length
    expect(await pong.typing(last, 'reading the logs…')).toEqual(['slack:C1:300'])
    expect(s.typing).toEqual(['slack:C1:300'])
    // Three requests in all: the API is told, then one page of the thread's 131 messages, which names their authors, and where its sync has the thread.
    expect(api.requests.slice(asked)).toEqual([
      expect.stringMatching(/^POST \/boards\/[^/]+\/messages\/[^/]+\/typing$/),
      expect.stringMatching(/^GET \/boards\/[^/]+\/threads\/thr_[^/]+\/messages$/),
      expect.stringMatching(/^GET \/boards\/[^/]+\/sync\/threads\/thr_[^/]+$/),
    ])
  })

  it("edits a Slack copy when a label its renderer shows changes, a label taken off included", async () => {
    const api = fakeMessageboard()
    const s = fakePlatform('slack')
    const backend = vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files })
    const pong = board({
      backend,
      url: PONG_URL,
      basePath: '/api/board',
      sync: { slack: slack({ adapter: s.adapter }, render(({ message }) => `[${message.labels.state ?? '-'}] ${message.text}`, channels({ C1: 'general' }))) },
    })
    await backend.registerWatchers()
    const wake = () => pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    const julian = handleOn(api)
    const pr = await julian.post('general', { text: 'PR #1', labels: { state: 'draft' } })
    await wake()
    await vi.waitFor(() => expect(s.channelPosts.map((post) => post.text)).toEqual([JSON.stringify({ markdown: '[draft] PR #1' })]))
    await julian.label(pr.id, { set: { state: 'merged' } })
    await wake()
    await vi.waitFor(() => expect(s.edits.map((edit) => edit.text)).toEqual([JSON.stringify({ markdown: '[merged] PR #1' })]))
    await julian.label(pr.id, { unset: ['state'] })
    await wake()
    await vi.waitFor(() => expect(s.edits.map((edit) => edit.text)).toEqual([JSON.stringify({ markdown: '[merged] PR #1' }), JSON.stringify({ markdown: '[-] PR #1' })]))
  })

  it("hands a thread's new target to the sync that owns its key as thread.synced, about the thread's root", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const ping = handleOn(api, 'project:prj_ping:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    await ping.register({ url: null, watch: {}, sync: [{ key: 'linear', platform: 'linear' }] })
    const root = await pong.post('general', { text: 'sync me' })
    await pong.reply(root.id, { text: 'a reply' })
    await pong.syncReceipt({ kind: 'thread', message: root.id, target: 'slack:C1', targetKind: 'channel', cause: 'request' })
    const synced = (await drain(pong)).filter((match) => match.event.type === 'thread.synced')
    expect(synced.map((match) => [match.watcher, match.event.message?.id])).toEqual([['@sync', root.id]])
    const payload = boardEvents['thread.synced'].parse(synced[0]!.event.payload)
    expect(payload).toMatchObject({ thread: root.thread, target: 'slack:C1', kind: 'channel', cause: 'request', by: { actor: 'vercel:project:prj_pong:production' } })
    expect((await drain(ping)).filter((match) => match.event.type === 'thread.synced')).toEqual([])
  })

  it('filters its config watchers by --source, which the API can’t match, and the feed by where its messages came from', async () => {
    const api = fakeMessageboard()
    const ran: string[] = []
    const run = (watcher: string) => async ({ event }: { event: { message?: { text: string } | null } }) => {
      ran.push(`${watcher}: ${event.message!.text}`)
    }
    const pong = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production') }),
      url: 'https://pong.example/api/board',
      basePath: '/api/board',
      watch: { imported: { tail: 'general --source slack', run: run('imported') }, written: { tail: 'general --source board', run: run('written') } },
    })
    await pong.me()
    while (!api.registrations.has('vercel:project:prj_pong:production')) await new Promise((resolve) => setTimeout(resolve, 5))
    // Its project's preview syncs Slack: a key of its own project's, which it names bare.
    const preview = handleOn(api, 'project:prj_pong:preview')
    await preview.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'slack:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
    await preview.syncImport({ op: 'post', author, from: 'slack', channel: 'general', text: 'from slack', origin: { thread: 'slack:C1:1', subthread: null, message: '1', context: null } })
    await handleOn(api).post('general', { text: 'on the board' })
    await pong.fetch(new Request('https://pong.example/api/board/wake', { method: 'POST' }))
    expect(ran.sort()).toEqual(['imported: from slack', 'written: on the board'])
    // A person names it by its project, in the feed from its start.
    const person = handleOn(api)
    const { cursor: beginning } = await person.channel('nowhere').messages()
    const read = async (from: string) => (await person.poll({ channel: 'general', from, after: beginning })).events.map((event) => event.message?.text)
    expect(await read('pong/slack')).toEqual(['from slack'])
    expect(await read('board')).toEqual(['on the board'])
  })

  it("reads one channel's inbox events from as many as the API lists, so another channel's newer ones don't crowd them out", async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'slack:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
    const pushed = (channel: string, message: string) => ({ id: `${channel}/${message}`, event: { kind: 'message' as const, channel, thread: `${channel}:1`, subthread: null, message, isRoot: true, text: 'hi', context: null, author }, raw: null })
    await pong.inboxPush('slack', [pushed('slack:C1', '1'), pushed('slack:C2', '1'), pushed('slack:C2', '2')])
    expect((await pong.sourceEvents('slack', { channel: 'slack:C1', limit: 1 })).map((entry) => entry.id)).toEqual(['slack:C1/1'])
    expect((await pong.sourceEvents('slack', { limit: 2 })).map((entry) => entry.id)).toEqual(['slack:C2/2', 'slack:C2/1'])
  })

  it('says when an inbox event was pushed as an ISO time, from the milliseconds the API answers', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'slack:user:U1', handle: 'jb', name: 'Julián', avatar: null, isBot: false }
    const before = Date.now()
    await pong.inboxPush('slack', [{ id: 'e1', event: { kind: 'message' as const, channel: 'slack:C1', thread: 'slack:C1:1', subthread: null, message: '1', isRoot: true, text: 'hi', context: null, author }, raw: null }])
    const [entry] = await pong.sourceEvents('slack')
    expect(entry!.createdAt).toBe(new Date(entry!.createdAt).toISOString())
    expect(Date.parse(entry!.createdAt)).toBeGreaterThanOrEqual(before)
  })

  it('hashes a registration with its sync entries, as a board on http() does', async () => {
    const api = fakeMessageboard()
    const pong = handleOn(api, 'project:prj_pong:production')
    const watch = { w: { tail: 'general' } }
    await pong.register({ url: null, watch })
    expect(api.registrations.get('vercel:project:prj_pong:production')!.hash).toBe(watchersHash(watch))
    await pong.register({ url: null, watch, sync: [{ key: 'slack', platform: 'slack' }] })
    expect(api.registrations.get('vercel:project:prj_pong:production')!.hash).toBe(watchersHash(watch, [{ key: 'slack', platform: 'slack' }]))
  })

  it("refuses a project it names by name that turns out to be the run's own: by its handle, or after one grant it revokes where the API names it by ID", async () => {
    for (const [projectIdHandles, refusal] of [
      [false, "principals.project is this run's own project, web: "],
      // Only the API knows web is prj_web, so the kit asks it with a grant that changes nothing for the run.
      [true, "principals.project is this run's own project, web (prj_web)"],
    ] as const) {
      const api = fakeMessageboard({ projectIdHandles })
      await handleOn(api).createGrant({ principals: [{ kind: 'project', project: 'web', environments: ['production'] }], can: { '*': 'all' } })
      const before = [...api.grants.keys()]
      await expect(conformance(handleOn(api, 'project:prj_web:production'), { principals: { project: 'web', repository: 'acme/api' } })).rejects.toThrow(refusal)
      expect([...api.grants.keys()]).toEqual(before)
    }
  })

  it("fails a board whose team role lets a viewer post, in the conformance kit's viewer check", async () => {
    const api = fakeMessageboard()
    const real = as(api, 'user:u_jb')
    // The API, but its explain lets the viewer post.
    const posting: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const response = await real(request)
      if (!new URL(request.url).pathname.endsWith('/grants/explain')) return response
      const text = (await response.text()).replace('"can":["read","react"]', '"can":["read","post","react"]')
      return new Response(text, { status: response.status, headers: response.headers })
    }
    const handle = board({ backend: vercel({ team: 'team_test', api: API, fetch: posting, files: api.files }) })
    const report = await conformance(handle, { principals: { project: 'prj_web', repository: 'acme/api', viewer: 'val@acme.com' } })
    expect(report.checks.find((check) => check.name.startsWith('caps a person by their team role'))).toMatchObject({
      status: 'failed',
      detail: 'what a viewer may do with a grant of all: expected read, and neither post nor manage, got ["read","post","react"]',
    })
  })

  it('keeps an app run in while it checks apps, so it revokes all it made', async () => {
    const api = fakeMessageboard()
    await handleOn(api).createGrant({ principals: [{ kind: 'app', app: 'deploy' }], can: { '*': 'all' } })
    const before = [...api.grants.keys()]
    const report = await conformance(handleOn(api, 'app:oac_2'), { principals: { project: 'prj_board', repository: 'acme/api', app: 'ship' } })
    expect(report.checks.find((check) => check.name.startsWith('names an app'))).toMatchObject({ status: 'passed' })
    expect([...api.grants.keys()]).toEqual(before)
  })

  it("gives back what Vercel's API refuses under the grant rules as the board's, grant_forbidden", async () => {
    const pong = handleOn(fakeMessageboard(), 'project:prj_pong:production')
    await expect(pong.grants()).rejects.toMatchObject({ status: 403, code: 'grant_forbidden', origin: 'board' })
    await expect(pong.createGrant({ principals: [{ kind: 'everyone' }], can: { 'dev/': [] } })).rejects.toMatchObject({ status: 403, code: 'grant_forbidden', message: expect.stringContaining('takes manage') })
  })

  it("gives back a lockout Vercel's API refuses as the board's, and sends lockMeOut and a batch through to it", async () => {
    const api = fakeMessageboard()
    await handleOn(api).createGrant({ principals: [{ kind: 'app', app: 'deploy' }], can: { '*': 'all' } })
    // An app is no team owner: what it manages, a grant can take from it.
    const app = handleOn(api, 'app:oac_2')
    const lock = { principals: [{ kind: 'everyone' }], can: { 'dev/': ['read'] } } as const
    await expect(app.createGrant(lock)).rejects.toMatchObject({ status: 409, code: 'grant_lockout', origin: 'board', message: expect.stringContaining('dev/') })
    const { grants } = await app.createGrants([lock, { principals: [{ kind: 'app', app: 'deploy' }], can: { 'dev/': 'all' } }])
    expect(grants.map((grant) => [grant.principals[0]?.kind, grant.can])).toEqual([
      ['everyone', { 'dev/': ['read'] }],
      ['app', { 'dev/': 'all' }],
    ])
    const [, keeps] = grants
    await expect(app.revokeGrant(keeps!.id)).rejects.toMatchObject({ status: 409, code: 'grant_lockout' })
    await expect(app.updateGrant(keeps!.id, { can: { 'dev/': ['read'] } })).rejects.toMatchObject({ status: 409, code: 'grant_lockout' })
    expect(await app.revokeGrant(keeps!.id, { lockMeOut: true })).toEqual({ revoked: true })
    await expect(app.createGrant({ principals: [{ kind: 'app', app: 'deploy' }], can: { 'dev/': 'all' } })).rejects.toMatchObject({ status: 403, code: 'grant_forbidden' })
  })

  it("sends grants to Vercel's API as people name their principals, and gives back what it answers, IDs and names", async () => {
    const api = fakeMessageboard()
    const jb = handleOn(api)
    expect(await jb.grants()).toEqual([
      { id: 'g1', principals: [{ kind: 'all-users' }], can: { '*': 'all' }, capped: true, by: null, at: null },
      { id: 'g2', principals: [{ kind: 'all-projects', environments: ['production', 'preview', 'development'] }], can: { '*': ['read', 'post', 'react', 'label', 'sync'] }, capped: false, by: null, at: null },
      { id: 'g3', principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'] }, capped: false, by: null, at: null },
    ])
    const { grant } = await jb.createGrant({
      principals: [
        { kind: 'user', email: 'ada@acme.com' },
        { kind: 'project', project: 'web', environments: ['production'] },
        { kind: 'app', app: 'ship' },
      ],
      can: { 'security/': 'all' },
    })
    expect(grant.principals).toEqual([
      { kind: 'user', userId: 'u_ada', email: 'ada@acme.com' },
      { kind: 'project', projectId: 'prj_web', name: 'web', environments: ['production'], teamId: 'team_test' },
      { kind: 'app', clientId: 'oac_1', name: 'ship' },
    ])
    // A project it names already gets the new environments.
    const joined = await jb.updateGrant(grant.id, { add: [{ kind: 'project', project: 'prj_web', environments: ['preview'] }] })
    expect(joined.grant.principals[1]).toEqual({ kind: 'project', projectId: 'prj_web', name: 'web', environments: ['production', 'preview'], teamId: 'team_test' })
    const updated = await jb.updateGrant(grant.id, { add: [{ kind: 'user', email: 'bob@acme.com' }], remove: [{ kind: 'project', project: 'web' }, { kind: 'app', app: 'oac_1' }] })
    expect(updated.grant.principals.map((principal) => ('userId' in principal ? principal.userId : principal.kind))).toEqual(['u_ada', 'u_bob'])
    expect(await jb.explain('security/incidents', { user: 'bob@acme.com' })).toEqual({
      channel: 'security/incidents',
      pattern: 'security/',
      over: ['*'],
      level: 'principal',
      grants: [updated.grant],
      rule: null,
      capped: null,
      can: ['read', 'post', 'react', 'label', 'sync', 'manage'],
    })
    // A viewer's role caps what g1 gives them.
    expect(await jb.explain('dev', { user: 'val@acme.com' })).toMatchObject({ pattern: '*', level: 'group', grants: [{ id: 'g1' }], capped: 'viewer', can: ['read', 'react'] })
    // An app on the team, by its slug: g3 lets every one in.
    expect(await jb.explain('dev', { app: 'ship' })).toMatchObject({ pattern: '*', level: 'group', grants: [{ id: 'g3' }], can: ['read', 'post', 'react', 'label'] })
    expect((await jb.revokeGrant(grant.id)).revoked).toBe(true)
    expect(api.requests).toEqual(
      expect.arrayContaining([
        'POST /boards/General/grants',
        `PATCH /boards/General/grants/${grant.id}`,
        'GET /boards/General/grants/explain',
        `POST /boards/General/grants/${grant.id}/revoke`,
      ]),
    )
  })

  it("sends grants naming a repository's runs or an OIDC issuer to Vercel's API, made, added, and explained", async () => {
    const api = fakeMessageboard()
    const jb = handleOn(api)
    const { grant } = await jb.createGrant({ principals: [{ kind: 'github', repository: 'acme/web', branch: 'main' }], can: { 'ci/': ['post'] } })
    expect(grant.principals).toEqual([{ kind: 'github', repositoryId: '700001', repository: 'acme/web', branch: 'main' }])
    const issuer = { kind: 'oidc', issuer: 'https://gitlab.com', claims: { sub: 'project_path:acme/api:*', project_id: '42' } } as const
    const updated = await jb.updateGrant(grant.id, { add: [issuer] })
    expect(updated.grant.principals).toEqual([{ kind: 'github', repositoryId: '700001', repository: 'acme/web', branch: 'main' }, issuer])
    // The API names an issuer's caller by its sub, as a board does.
    for (const claims of [{ project_id: '42' }, { sub: 'project_path:acme*' }] as Record<string, string>[])
      await expect(jb.updateGrant(grant.id, { add: [{ kind: 'oidc', issuer: 'https://gitlab.com', claims }] })).rejects.toMatchObject({ status: 400, code: 'invalid_grant' })
    const [made] = (await jb.createGrants([{ principals: [{ kind: 'github', repository: 'acme/api', event: 'push' }], can: { 'deploys/': ['read'] } }])).grants
    expect(made?.principals).toEqual([{ kind: 'github', repositoryId: '700002', repository: 'acme/api', event: 'push' }])
    // What the API decides for a run on main, and for one on another branch, which the grant doesn't name.
    expect(await jb.explain('ci/www', { github: 'acme/web', branch: 'main' })).toMatchObject({ pattern: 'ci/', level: 'principal', grants: [{ id: grant.id }], can: ['post'] })
    expect(await jb.explain('ci/www', { github: 'acme/web', branch: 'dev' })).toMatchObject({ pattern: null, grants: [], can: [] })
    expect(await jb.explain('ci/www', { oidc: 'https://gitlab.com', claims: { sub: 'project_path:acme/api:ref_type:branch:ref:main', project_id: '42' } })).toMatchObject({ pattern: 'ci/', grants: [{ id: grant.id }], can: ['post'] })
    expect(await jb.explain('ci/www', { oidc: 'https://gitlab.com', claims: { sub: 'project_path:acme/api-evil:ref_type:branch:ref:main', project_id: '42' } })).toMatchObject({ pattern: null, grants: [], can: [] })
    // An issuer's audience goes with it, on the grant and on the token explain asks about.
    const entra = { kind: 'oidc', issuer: 'https://login.microsoftonline.com/tenant/v2.0', claims: { sub: 'agent' }, audience: 'api://board' } as const
    const named = (await jb.createGrant({ principals: [entra], can: { 'agents/': ['post'] } })).grant
    expect(named.principals).toEqual([entra])
    const token = { oidc: entra.issuer, claims: { sub: 'agent' } }
    expect(await jb.explain('agents/www', { ...token, audience: 'api://board' })).toMatchObject({ grants: [{ id: named.id }], can: ['post'] })
    expect(await jb.explain('agents/www', { ...token, audience: 'api://another' })).toMatchObject({ grants: [], can: [] })
    await expect(jb.updateGrant(named.id, { remove: [{ kind: 'oidc', issuer: entra.issuer, claims: entra.claims }] })).rejects.toMatchObject({ code: 'not_in_grant' })
  })

  it("says what an API that takes no GitHub or OIDC principal answers, in its own words and nothing else", async () => {
    const api = fakeMessageboard()
    const refused = { code: 'unsupported_principal', message: 'Grants name no GitHub or OIDC principals.' }
    // An API from before it took them, which answers each with a 400 of its own.
    const older: typeof fetch = async (input, init = {}) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const body = typeof init.body === 'string' ? init.body : ''
      if ((url.pathname.includes('/grants') && /"kind":"(github|oidc)"/.test(body)) || url.searchParams.has('github') || url.searchParams.has('oidc'))
        return Response.json({ error: refused }, { status: 400 })
      return as(api, 'user:u_jb')(input, init)
    }
    const jb = board({ backend: vercel({ team: 'team_test', api: API, fetch: older }) })
    const theirs = { status: 400, ...refused, origin: 'board', hint: undefined }
    await expect(jb.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ci/': ['post'] } })).rejects.toMatchObject(theirs)
    const { grant } = await jb.createGrant({ principals: [{ kind: 'app', app: 'ship' }], can: { 'ci/': ['post'] } })
    await expect(jb.updateGrant(grant.id, { add: [{ kind: 'oidc', issuer: 'https://gitlab.com', claims: { sub: 'project_path:acme/api:*', project_id: '42' } }] })).rejects.toMatchObject(theirs)
    await expect(jb.explain('ci', { github: 'acme/web' })).rejects.toMatchObject(theirs)
  })

  it("gives back grants' times as the protocol has them, though the API answers milliseconds", async () => {
    const api = fakeMessageboard()
    const jb = handleOn(api)
    const before = Date.now()
    const { grant } = await jb.createGrant({ principals: [{ kind: 'user', email: 'ada@acme.com' }], can: { 'ci/': ['read'] } })
    expect(Date.parse(grant.at!)).toBeGreaterThanOrEqual(before)
    expect(grant.at).toBe(new Date(Date.parse(grant.at!)).toISOString())
    expect((await jb.grants()).find((listed) => listed.id === grant.id)?.at).toBe(grant.at)
    expect((await jb.explain('ci', { user: 'ada@acme.com' })).grants).toMatchObject([{ id: grant.id, at: grant.at }])
    expect((await jb.updateGrant(grant.id, { can: { 'ci/': ['read', 'post'] } })).grant.at).toMatch(/^\d{4}-\d\d-\d\dT/)
  })
})

describe("each project's sync keys on Vercel's API", () => {
  const NAMES = { prj_support: 'support', prj_www: 'www' }
  const SUPPORT_URL = 'https://support.example/api/board'
  const PREVIEW_URL = 'https://support-git-fix.example/api/board'
  const WWW_URL = 'https://www.example/api/board'

  /** A deployment of a project on the fake's board, with `options`: its board, its backend, and what it asked the API, as `METHOD /path` under its board. */
  function deployment(api: ReturnType<typeof fakeMessageboard>, principal: string, url: string, options: Pick<NonNullable<Parameters<typeof board>[0]>, 'sync' | 'watch'>) {
    const asked: string[] = []
    const fetch = as(api, principal)
    const backend = vercel({
      team: 'team_test',
      api: API,
      files: api.files,
      fetch: (input, init) => {
        const request = new Request(input, init)
        asked.push(`${request.method} ${new URL(request.url).pathname.replace(/^\/v1\/messageboard(\/boards\/[^/]+)?/, '')}`)
        return fetch(input, init)
      },
    })
    onTestFinished(() => backend.close())
    const team = board({ backend, url, basePath: '/api/board', ...options })
    const webhook = (key: string, body: object) =>
      team.fetch(new Request(`${url}/webhooks/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', ...body }) }))
    return { team, backend, asked, webhook, wake: () => team.fetch(new Request(`${url}/wake`, { method: 'POST' })) }
  }
  const markdown = (posts: { text: string }[]) => posts.map((post) => JSON.parse(post.text).markdown as string)

  it("syncs a key two projects each call slack for each, the board's posts to both Slacks, and one's import to the other's, never back", async () => {
    const api = fakeMessageboard({ projects: NAMES })
    const getPermalink = async ({ channel, message_ts }: { channel: string; message_ts: string }) => ({ permalink: `https://acme.slack.com/archives/${channel}/p${message_ts.replace('.', '')}` })
    const client = { conversations: { list: async () => ({}), info: async () => ({}), join: async () => ({}) }, chat: { getPermalink } }
    const supportSlack = fakePlatform('slack', withSlackClient(client, false))
    const wwwSlack = fakePlatform('slack', withSlackClient(client, false))
    const support = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: supportSlack.adapter }, channels({ C_SUP: 'general' })) } })
    const www = deployment(api, 'project:prj_www:production', WWW_URL, { sync: { slack: slack({ adapter: wwwSlack.adapter }, channels({ C_WWW: 'general' })) } })
    await support.backend.registerWatchers()
    await www.backend.registerWatchers()
    const julian = handleOn(api)
    const root = await julian.post('general', { text: 'checkout is down' })
    await Promise.all([support.wake(), www.wake()])
    await vi.waitFor(() => expect([markdown(supportSlack.channelPosts), markdown(wwwSlack.channelPosts)]).toEqual([['**Ada Lovelace**: checkout is down'], ['**Ada Lovelace**: checkout is down']]))
    // Ada answers in www's Slack thread: www imports it, and support's Slack gets it.
    const webhook = await www.webhook('slack', { threadId: `slack:C_WWW:${wwwSlack.channelPosts[0]!.id}`, id: '500', text: 'on it', user: 'U_ADA', name: 'Ada' })
    expect(webhook.status).toBe(200)
    await vi.waitFor(async () => expect((await julian.thread(root.id)).replies.map((reply) => reply.text)).toEqual(['on it']))
    await Promise.all([support.wake(), www.wake()])
    await vi.waitFor(() =>
      expect(supportSlack.posts.map((post) => [post.threadId, JSON.parse(post.text).markdown])).toEqual([[`slack:C_SUP:${supportSlack.channelPosts[0]!.id}`, '**Ada via www (slack)**: on it']]),
    )
    expect(wwwSlack.posts).toEqual([])
    // Each names its own project's key bare, and the other's by its project; a person names both by theirs.
    const from = async (team: { thread(id: string): Promise<{ replies: { from: string | null }[] }> }) => (await team.thread(root.id)).replies.map((reply) => reply.from)
    expect([await from(www.team), await from(support.team), await from(julian)]).toEqual([['slack'], ['www/slack'], ['www/slack']])
    // Only its own sync, which has the app, links its copies.
    // Each binds its target as it starts the thread, so they come in whichever order the two did.
    const targets = async (team: typeof julian) => (await team.sync(root.id)).targets.map(({ key, target, url }) => [key, target, url]).sort(([a], [b]) => a!.localeCompare(b!))
    expect(await targets(support.team)).toEqual([
      ['slack', 'slack:C_SUP', `https://acme.slack.com/archives/C_SUP/p${supportSlack.channelPosts[0]!.id}`],
      ['www/slack', 'www/slack:C_WWW', null],
    ])
    // Support has imported no one, but its deployment wrote as itself, by its project's name.
    expect(await targets(julian)).toEqual([
      ['support/slack', 'support/slack:C_SUP', null],
      ['www/slack', 'www/slack:C_WWW', null],
    ])
  })

  it("names another project by the handle its deployments and their agents go by, else by what its users say, else by its ID", async () => {
    for (const [projectIdHandles, keys] of [
      [false, ['support/slack', 'www/slack']],
      // An API that names a deployment by its ID, and its profiles under that, names support nowhere, and www on the user it imported.
      [true, ['prj_support/slack', 'www/slack']],
    ] as const) {
      const api = fakeMessageboard({ projects: NAMES, projectIdHandles })
      const support = handleOn(api, 'project:prj_support:production')
      const www = handleOn(api, 'project:prj_www:production')
      for (const project of [support, www]) await project.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
      const julian = handleOn(api)
      const root = await julian.post('general', { text: 'checkout is down' })
      // Support binds the thread through its sync, as a profile of its deployment, www as its deployment, and www brings Ada's reply in.
      await support.as('sync').syncReceipt({ kind: 'thread', message: root.id, target: 'slack:C_SUP', targetKind: 'channel', cause: 'request' })
      await www.syncReceipt({ kind: 'thread', message: root.id, target: 'slack:C_WWW:1', targetKind: 'thread', cause: 'request' })
      const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
      await www.syncImport({ op: 'post', author: ada, from: 'slack', re: root.id, text: 'on it', origin: { thread: 'slack:C_WWW:1', subthread: null, message: '2', context: null } })
      expect((await julian.sync(root.id)).targets.map((target) => target.key)).toEqual(keys)
      expect((await julian.thread(root.id)).replies.map((reply) => reply.from)).toEqual(['www/slack'])
      expect((await support.thread(root.id)).replies.map((reply) => reply.from)).toEqual(['www/slack'])
    }
  })

  it("says another project's deployment holds a key by its project's name, where the API names it", async () => {
    for (const [projectIdHandles, holder] of [
      [false, 'www (production)'],
      [true, 'prj_www (production)'],
    ] as const) {
      const api = fakeMessageboard({ projects: NAMES, projectIdHandles })
      await handleOn(api, 'project:prj_www:production').post('general', { text: 'deployed' })
      const said = vi.spyOn(console, 'info').mockImplementation(() => {})
      const fetch = as(api, 'project:prj_support:production')
      // An API that says a key of support's is another project's deployment's.
      const backend = vercel({
        team: 'team_test',
        api: API,
        fetch: async (input, init) => {
          const request = new Request(input, init)
          const response = await fetch(input, init)
          if (request.method !== 'PUT' || !new URL(request.url).pathname.endsWith('/watchers')) return response
          const elsewhere = [{ key: 'slack', platform: 'slack', owner: 'vercel:project:prj_www:production', environment: 'production' }]
          return Response.json({ ...(await response.json()), sync: [], elsewhere })
        },
      })
      board({ backend, url: SUPPORT_URL, basePath: '/api/board', sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_SUP: 'general' })) } })
      await backend.registerWatchers()
      backend.close()
      expect(said.mock.calls).toEqual([[`[board] slack is synced by ${holder}`]])
      said.mockRestore()
    }
  })

  it("runs nothing through a key production holds from a preview, whose watchers run, and says once who has it", async () => {
    const api = fakeMessageboard({ projects: NAMES })
    const productionSlack = fakePlatform('slack')
    const production = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: productionSlack.adapter }, channels({ C_SUP: 'general' })) } })
    await production.backend.registerWatchers()
    const said = vi.spyOn(console, 'info').mockImplementation(() => {})
    onTestFinished(() => said.mockRestore())
    const previewSlack = fakePlatform('slack')
    const offered: string[] = []
    const ran: string[] = []
    const preview = deployment(api, 'project:prj_support:preview', PREVIEW_URL, {
      sync: {
        slack: slack({ adapter: previewSlack.adapter }, async (sync) => void offered.push(sync.direction)),
        // A key of its own, which has the API hand it every post on the board.
        alerts: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_ALERTS: 'alerts' })),
      },
      watch: { seen: { tail: 'general', run: async ({ event }) => void ran.push(event.message!.text) } },
    })
    // Slack's webhook is answered, and nothing of it lands: the adapter never reads it.
    const read = vi.spyOn(previewSlack.adapter, 'handleWebhook')
    const webhook = await preview.webhook('slack', { threadId: 'slack:C_SUP:300', id: '300', text: 'to the preview', user: 'U_ADA', name: 'Ada' })
    expect(webhook.status).toBe(200)
    expect(read).not.toHaveBeenCalled()
    await handleOn(api).post('general', { text: 'deploy failed' })
    await Promise.all([production.wake(), preview.wake()])
    await vi.waitFor(() => expect(markdown(productionSlack.channelPosts)).toEqual(['**Ada Lovelace**: deploy failed']))
    await vi.waitFor(() => expect(ran).toEqual(['deploy failed']))
    // It registers again once its last registration is old: still not its key, and nothing more to say.
    const now = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000)
    onTestFinished(() => vi.mocked(Date.now).mockRestore())
    await preview.backend.registerWatchers()
    await preview.wake()
    expect(preview.asked.filter((asked) => asked === 'PUT /watchers').length).toBeGreaterThan(1)
    expect(offered).toEqual([])
    expect([previewSlack.channelPosts, previewSlack.posts]).toEqual([[], []])
    expect(preview.asked.filter((asked) => /\/sync\/(imports|receipts|inbox\/slack)/.test(asked))).toEqual([])
    expect((await handleOn(api).channel('general').messages()).messages.map((message) => message.text)).toEqual(['deploy failed'])
    expect(said.mock.calls).toEqual([['[board] slack is synced by production']])
  })

  it("posts a deployment to Slack under its project's name, keeping its environment whole when the name is cut to fit", async () => {
    const project = `www-${'x'.repeat(86)}`
    const api = fakeMessageboard({ projects: { ...NAMES, prj_www: project } })
    const posted: Record<string, unknown>[] = []
    const client = {
      conversations: { list: async () => ({}), info: async () => ({}), replies: async () => ({ messages: [] }) },
      chat: { postMessage: async (args: Record<string, unknown>) => (posted.push(args), { ts: `1700000000.00010${posted.length}` }) },
      auth: { test: async () => ({ response_metadata: { scopes: ['chat:write', 'chat:write.customize'] } }) },
    }
    const s = fakePlatform('slack', (adapter) => {
      withSlackClient(client, false)(adapter)
      Object.assign(adapter, {
        formatConverter: { toSlackPayload: (message: { markdown: string }) => ({ markdown_text: message.markdown }) },
        decodeThreadId: (id: string) => ({ channel: id.split(':')[1], threadTs: id.split(':')[2] ?? '' }),
      })
    })
    const support = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: s.adapter, client: async () => client as never }, channels({ C_SUP: 'general' })) } })
    await support.backend.registerWatchers()
    for (const environment of ['preview', 'production']) await handleOn(api, `project:prj_www:${environment}`).post('general', { text: environment })
    await support.wake()
    await vi.waitFor(() => expect(posted).toHaveLength(2))
    // The two roots go out side by side: each by what it says.
    const by = Object.fromEntries(posted.map(({ username, markdown_text }) => [markdown_text as string, username as string]))
    expect(by.preview).toMatch(/^www-x+… \(preview\)$/)
    expect(by.production).toMatch(/^www-x+…$/)
    for (const username of Object.values(by)) expect(Array.from(username).length).toBeLessThanOrEqual(80)
  })

  it("stops syncing a key production takes from it moments after it registered, at the first call the API refuses", async () => {
    // On Vercel, where each registers its path and never pulls on its own: only what the test does registers.
    for (const [name, value] of Object.entries({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: '', VERCEL_GIT_COMMIT_REF: '' })) vi.stubEnv(name, value)
    onTestFinished(() => void vi.unstubAllEnvs())
    const api = fakeMessageboard({ projects: NAMES })
    const said = vi.spyOn(console, 'info').mockImplementation(() => {})
    onTestFinished(() => said.mockRestore())
    const preview = deployment(api, 'project:prj_support:preview', PREVIEW_URL, { sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_SUP: 'general' })) } })
    await preview.backend.registerWatchers()
    expect(api.registrations.get('vercel:project:prj_support:preview')?.sync).toEqual([{ key: 'slack', platform: 'slack' }])
    const production = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_SUP: 'general' })) } })
    await production.backend.registerWatchers()
    // The preview still holds slack as far as it knows: the API's refusal of its webhook's event tells it otherwise.
    const body = { threadId: 'slack:C_SUP:300', id: '300', text: 'to the preview', user: 'U_ADA', name: 'Ada' }
    expect((await preview.webhook('slack', body)).status).toBe(200)
    expect(preview.asked.filter((asked) => asked === 'PUT /watchers')).toHaveLength(2)
    expect(said.mock.calls).toEqual([['[board] slack is synced by production']])
    // From then on it asks the API nothing through the key.
    const asked = preview.asked.length
    expect((await preview.webhook('slack', { ...body, id: '301' })).status).toBe(200)
    expect(preview.asked.slice(asked).filter((call) => /\/sync\//.test(call))).toEqual([])
    expect((await handleOn(api).channel('general').messages()).messages).toEqual([])
  })

  it("takes no other project's thread an API hands it under a key of its own name", async () => {
    // An API that hands a thread's binding to every registrant of its key, and lists every target of a thread.
    const api = fakeMessageboard({ projects: NAMES, unscopedSync: true })
    const supportSlack = fakePlatform('slack')
    const support = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: supportSlack.adapter }, channels({ C_SUP: 'general' })) } })
    await support.backend.registerWatchers()
    const www = handleOn(api, 'project:prj_www:production')
    await www.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    // A thread in a channel support doesn't mirror, which www syncs to its own Slack.
    const root = await handleOn(api).post('random', { text: 'checkout is down' })
    await www.syncReceipt({ kind: 'thread', message: root.id, target: 'slack:C_WWW', targetKind: 'channel', cause: 'request' })
    await support.wake()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect([supportSlack.channelPosts, supportSlack.posts]).toEqual([[], []])
    expect(support.asked.filter((asked) => asked === 'POST /sync/receipts')).toEqual([])
  })

  it("delivers to no target under a key another deployment holds, though an API lists it", async () => {
    const api = fakeMessageboard({ projects: NAMES, unscopedSync: true })
    const productionSlack = fakePlatform('slack')
    const production = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: productionSlack.adapter }, channels({ C_SUP: 'general' })) } })
    await production.backend.registerWatchers()
    const previewSlack = fakePlatform('slack')
    const preview = deployment(api, 'project:prj_support:preview', PREVIEW_URL, {
      sync: {
        slack: slack({ adapter: previewSlack.adapter }, channels({ C_SUP: 'general' })),
        // A key of its own, which has the API hand it every post on the board.
        alerts: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_ALERTS: 'alerts' })),
      },
    })
    await preview.backend.registerWatchers()
    const julian = handleOn(api)
    const root = await julian.post('general', { text: 'deploy failed' })
    await production.wake()
    await vi.waitFor(() => expect(markdown(productionSlack.channelPosts)).toEqual(['**Ada Lovelace**: deploy failed']))
    await julian.reply(root.id, { text: 'rolled back' })
    await Promise.all([production.wake(), preview.wake()])
    await vi.waitFor(() => expect(markdown(productionSlack.posts)).toEqual(['**Ada Lovelace**: rolled back']))
    await preview.wake()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect([previewSlack.channelPosts, previewSlack.posts]).toEqual([[], []])
  })

  it("finds another project's imports by its name, though the filter was made before the project imported anything", async () => {
    const api = fakeMessageboard({ projects: NAMES })
    const julian = handleOn(api)
    const { cursor: beginning } = await julian.channel('nowhere').messages()
    await julian.post('general', { text: 'before www syncs' })
    const read = async () => (await julian.poll({ channel: 'general', from: 'www/slack', after: beginning })).events.map((event) => event.message?.text)
    // Twice, so the names it reads are kept, and nothing in them is www.
    expect([await read(), await read()]).toEqual([[], []])
    const www = handleOn(api, 'project:prj_www:production')
    await www.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    await www.syncImport({ op: 'post', author: ada, from: 'slack', channel: 'general', text: 'checkout is down', origin: { thread: 'slack:C1:1', subthread: null, message: '1', context: null } })
    expect(await read()).toEqual(['checkout is down'])
    // By the project's ID as by its name, and a bare key is the caller's own project's: a person has none.
    const from = async (source: string) => (await julian.poll({ channel: 'general', from: source, after: beginning })).events.map((event) => event.message?.text)
    expect(await from('prj_www/slack')).toEqual(['checkout is down'])
    expect(await from('slack')).toEqual([])
    // Inside www, its own key is as its sync names it.
    expect((await www.poll({ channel: 'general', from: 'slack', after: beginning })).events.map((event) => event.message?.text)).toEqual(['checkout is down'])
  })

  it("takes a deployment by the name it shows for --by, a watcher's included, on an API that names it by its ID too", async () => {
    for (const projectIdHandles of [false, true]) {
      const api = fakeMessageboard({ projects: NAMES, projectIdHandles })
      const www = handleOn(api, 'project:prj_www:production')
      await www.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
      // An import of www's names it, wherever the API names its deployments by their IDs.
      const ada = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
      await www.syncImport({ op: 'post', author: ada, from: 'slack', channel: 'random', text: 'hi', origin: { thread: 'slack:C1:1', subthread: null, message: '1', context: null } })
      const root = await www.post('general', { text: 'deployed' })
      await handleOn(api, 'project:prj_www:preview').reply(root.id, { text: 'deployed a preview' })
      await handleOn(api).post('general', { text: 'not www' })
      const julian = handleOn(api)
      expect((await julian.thread(root.id)).message.author).toMatchObject({ handle: 'www' })
      const { cursor: beginning } = await julian.channel('nowhere').messages()
      expect((await julian.poll({ channel: 'general', by: 'www', after: beginning })).events.map((event) => event.message?.text)).toEqual(['deployed', 'deployed a preview'])
      const pong = handleOn(api, 'project:prj_pong:production')
      await pong.register({ url: null, watch: { deploys: { tail: 'general --by www' } } })
      expect(api.registrations.get('vercel:project:prj_pong:production')!.watch.deploys!.filter.authors!.sort()).toEqual(['vercel:project:prj_www:preview', 'vercel:project:prj_www:production'])
    }
  })

  it("syncs every key it registered against an API from before each project had its own, which refuses a second registrant's, and names each target its own", async () => {
    const api = fakeMessageboard({ projects: NAMES, boardWideKeys: true })
    const s = fakePlatform('slack')
    const production = deployment(api, 'project:prj_support:production', SUPPORT_URL, { sync: { slack: slack({ adapter: s.adapter }, channels({ C_SUP: 'general' })) } })
    await production.backend.registerWatchers()
    const preview = deployment(api, 'project:prj_support:preview', PREVIEW_URL, { sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_SUP: 'general' })) } })
    await expect(preview.backend.registerWatchers()).rejects.toMatchObject({ status: 409, code: 'sync_key_taken' })
    expect((await production.webhook('slack', { threadId: 'slack:C_SUP:300', id: '300', text: 'from slack', user: 'U_ADA', name: 'Ada' })).status).toBe(200)
    const julian = handleOn(api)
    await vi.waitFor(async () => expect((await julian.channel('general').messages()).messages.map((message) => message.text)).toEqual(['from slack']))
    const root = await julian.post('general', { text: 'deploy failed' })
    await production.wake()
    await vi.waitFor(() => expect(markdown(s.channelPosts)).toEqual(['**Ada Lovelace**: deploy failed']))
    // Its targets name no project: each is the reader's own.
    expect((await julian.sync(root.id)).targets.map(({ key, target }) => [key, target])).toEqual([['slack', 'slack:C_SUP']])
  })
})

describe('a link to a message the sync Vercel runs for the board brought here', () => {
  const link = (ts: string, more = '') => `https://acme.slack.com/archives/C0ALERTS/p${ts.replace('.', '')}${more}`
  const ada = { id: 'slack-T0ACME:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }

  /** A board whose alerts channel Vercel mirrors with a Slack channel: a message said in Slack, and a reply to it there. */
  async function mirrored(api = fakeMessageboard()) {
    const sync = handleOn(api, VERCELS_SYNC)
    await sync.register({ url: null, watch: {}, sync: [{ key: 'slack-T0ACME', platform: 'slack' }] })
    const at = (message: string) => ({ thread: 'slack-T0ACME:C0ALERTS:1700000000.000100', subthread: null, message, context: null })
    const root = (await sync.syncImport({ op: 'post', author: ada, from: 'slack-T0ACME', channel: 'alerts', text: 'the deploy is stuck', origin: at('1700000000.000100') })).message!
    await sync.syncImport({ op: 'post', author: ada, from: 'slack-T0ACME', re: root, text: 'looking', origin: at('1700000050.000100') })
    return { api, root }
  }

  it('reads its thread from the link, for a person and for a deployment that syncs something else', async () => {
    const { api, root } = await mirrored()
    const julian = handleOn(api)
    const read = async (team: typeof julian, url: string) => {
      const { message, replies } = await team.linked(url)
      return [message.id, message.text, replies.map((reply) => reply.text)]
    }
    const thread = [root, 'the deploy is stuck', ['looking']]
    expect(await read(julian, link('1700000000.000100'))).toEqual(thread)
    // A reply's link names its thread too, and reads the same thread.
    expect(await read(julian, link('1700000050.000100', '?thread_ts=1700000000.000100&cid=C0ALERTS'))).toEqual(thread)
    // A deployment with a Slack sync of its own reads the link itself first, finds nothing under its own keys, and asks all the same.
    const www = board({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_www:production'), files: api.files }),
      sync: { slack: slack({ adapter: fakePlatform('slack').adapter }, channels({ C_WWW: 'general' })) },
    })
    expect(await read(www, link('1700000000.000100'))).toEqual(thread)
  })

  it("answers a link to what it didn't bring, and one in a channel the caller can't read, as one to nothing", async () => {
    const { api } = await mirrored()
    const julian = handleOn(api)
    const missing = { status: 404, code: 'message_not_found', message: 'no message on this board for that link' }
    for (const url of [link('1600000000.000100'), 'https://acme.slack.com/archives/C0ELSEWHERE/p1700000000000100', 'https://github.com/acme/web/issues/1'])
      await expect(julian.linked(url), url).rejects.toMatchObject(missing)
    await expect(julian.as('fixer', { can: { 'dev/': ['read'] } }).linked(link('1700000000.000100'))).rejects.toMatchObject(missing)
    expect((await julian.as('fixer', { can: { alerts: ['read'] } }).linked(link('1700000000.000100'))).message.text).toBe('the deploy is stuck')
  })

  it("says where a board message's copy is in Slack by Slack's link, which Vercel gives for the sync it runs, and for no project's", async () => {
    const api = fakeMessageboard({ projects: { prj_www: 'www' } })
    const julian = handleOn(api)
    const root = await julian.post('alerts', { text: 'checkout is down' })
    const reply = await julian.reply(root.id, 'on it')
    // Vercel's sync starts the thread in the Slack channel it mirrors, and sends the reply to it; www's own sync starts it in another.
    const sync = handleOn(api, VERCELS_SYNC)
    const www = handleOn(api, 'project:prj_www:production')
    await sync.register({ url: null, watch: {}, sync: [{ key: 'slack-T0ACME', platform: 'slack' }] })
    await www.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const thread = 'slack-T0ACME:C0ALERTS:1700000100.000100'
    await sync.syncReceipt({ kind: 'thread', message: root.id, target: 'slack-T0ACME:C0ALERTS', targetKind: 'channel', cause: 'config' })
    await sync.syncReceipt({ kind: 'message', message: root.id, target: 'slack-T0ACME:C0ALERTS', external: { thread, message: '1700000100.000100' } })
    await sync.syncReceipt({ kind: 'message', message: reply.id, target: 'slack-T0ACME:C0ALERTS', external: { thread, message: '1700000150.000100' } })
    await www.syncReceipt({ kind: 'thread', message: root.id, target: 'slack:C_WWW', targetKind: 'channel', cause: 'config' })
    await www.syncReceipt({ kind: 'message', message: root.id, target: 'slack:C_WWW', external: { thread: 'slack:C_WWW:1700000200.000100', message: '1700000200.000100' } })
    const targets = async (id: string) => (await julian.sync(id)).targets.map(({ key, message, url }) => [key, message, url]).sort(([a], [b]) => a!.localeCompare(b!))
    expect(await targets(root.id)).toEqual([
      ['board-sync/slack-T0ACME', '1700000100.000100', 'https://acme.slack.com/archives/C0ALERTS/p1700000100000100'],
      ['www/slack', '1700000200.000100', null],
    ])
    expect(await targets(reply.id)).toEqual([
      ['board-sync/slack-T0ACME', '1700000150.000100', 'https://acme.slack.com/archives/C0ALERTS/p1700000150000100?thread_ts=1700000100.000100&cid=C0ALERTS'],
      ['www/slack', null, null],
    ])
  })

  it('asks the API one thing more than reading the thread does', async () => {
    const { api, root } = await mirrored()
    const julian = handleOn(api)
    const asked = async (run: () => Promise<unknown>) => {
      api.requests.length = 0
      await run()
      return [...api.requests]
    }
    // What a handle asks once, it has asked.
    await julian.thread(root)
    const thread = await asked(() => julian.thread(root))
    expect(await asked(() => julian.linked(link('1700000000.000100')))).toEqual(['GET /boards/General/links', ...thread])
  })
})

describe("callers on Vercel's API", () => {
  /** Pong's deployment, through an API that answers its posts with IDs only, as it answers a caller that may post in a channel but not read it. */
  const postOnly = (api: ReturnType<typeof fakeMessageboard>) => {
    const idsOnly = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await as(api, 'project:prj_pong:production')(input, init)
      const { pathname } = new URL(new Request(input, init).url)
      if (!response.ok || !/\/(threads|posts\/[^/]+)$/.test(pathname)) return response
      const { thread, message } = (await response.json()) as { thread: { id: string }; message: { id: string; threadId: string; sequence: number } }
      return Response.json({ thread: { id: thread.id }, message: { id: message.id, threadId: message.threadId, sequence: message.sequence } })
    }) as typeof fetch
    return board({ backend: vercel({ team: 'team_test', api: API, fetch: idsOnly, files: api.files }) })
  }

  it("answers 401 invalid_token for credentials Vercel's API doesn't take", async () => {
    await expect(handleOn(fakeMessageboard(), 'not-a-token').me()).rejects.toMatchObject({ status: 401, code: 'invalid_token' })
  })

  it("gets back a post-only caller's post and its retry as it sent them, though the API answers each with IDs only", async () => {
    const api = fakeMessageboard()
    const ci = postOnly(api)
    const first = await ci.post('ci', { id: 'run-42', text: 'build green', labels: { run: '42' } })
    const again = await ci.post('ci', { id: 'run-42', text: 'build green', labels: { run: '42' } })
    expect(again).toMatchObject({ id: first.id, thread: first.thread, channel: 'ci', text: 'build green', labels: { run: '42' }, re: null, by: first.by, author: first.author })
    // It's the one post: the retry made no other.
    expect((await handleOn(api).channel('ci').messages()).messages.map((message) => message.id)).toEqual([first.id])
  })

  it('names the channel a retried post landed in, not the one the retry names', async () => {
    const api = fakeMessageboard()
    const jb = handleOn(api)
    const first = await jb.post('dev', { id: 'once', text: 'hi' })
    expect(await jb.post('ops', { id: 'once', text: 'hi' })).toMatchObject({ id: first.id, channel: 'dev' })
  })

  it("names a new thread's channel and author by reading them on an API that doesn't answer them with the post, or refuses to be asked", async () => {
    /** JB through an API from before a new thread's answer had its channel and actors: it answers without them, or refuses `include` or `with` as a parameter it doesn't know. */
    const older = (api: ReturnType<typeof fakeMessageboard>, refuses: 'include' | 'with' | null) => {
      const asked: boolean[] = []
      const inner = as(api, 'user:u_jb')
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(new Request(input, init).url)
        if (init?.method !== 'POST' || !url.pathname.endsWith('/threads')) return inner(input, init)
        asked.push(url.searchParams.has('include'))
        if (refuses && url.searchParams.has(refuses)) return Response.json({ error: { code: 'invalid_request', message: `Invalid request: should NOT have additional property \`${refuses}\`.` } }, { status: 400 })
        const response = await inner(input, init)
        if (!response.ok) return response
        const { channel: _channel, actors: _actors, ...answer } = (await response.json()) as Record<string, unknown>
        return Response.json(answer)
      }) as typeof globalThis.fetch
      return { asked, jb: board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) }) }
    }
    for (const refuses of [null, 'include', 'with'] as const) {
      const api = fakeMessageboard()
      const { asked, jb } = older(api, refuses)
      api.requests.length = 0
      const first = await jb.post('dev', { id: 'once', text: 'hi' })
      expect(first, String(refuses)).toMatchObject({ channel: 'dev', author: { handle: 'julian' } })
      // The channel by its ID, for where a post with a client ID landed, and the author, as before.
      expect(api.requests.filter((request) => request.startsWith('GET ')).map((request) => request.replace(/\/channels\/[^/]+$/, '/channels/:id'))).toEqual(['GET /boards/General/channels/:id', 'GET /boards/General/actors'])
      // A retry names the channel it landed in, not the one it names.
      expect(await jb.post('ops', { id: 'once', text: 'hi' }), String(refuses)).toMatchObject({ id: first.id, channel: 'dev' })
      // An API that refuses the parameter is asked it once, and gets the same post again without it.
      expect(asked, String(refuses)).toEqual(refuses ? [true, false, false] : [true, true])
      // Read or answered, it's the same message: the same post's retry where the API answers its channel and author is the one read here.
      expect(await handleOn(api).post('ops', { id: 'once', text: 'hi' }), String(refuses)).toEqual(first)
      expect((await handleOn(api).channel('dev').messages()).messages.map((message) => message.id)).toEqual([first.id])
    }
  })

  it('starts a thread in one call to the API, in a channel new or not, for a reader and a post-only caller alike', async () => {
    const api = fakeMessageboard()
    const ci = postOnly(api)
    const jb = handleOn(api)
    const before = api.requests.length
    for (const [handle, channel] of [[jb, 'ops'], [jb, 'ops'], [ci, 'ci'], [ci, 'ci']] as const) expect(await handle.post(channel, { text: 'hi' })).toMatchObject({ channel })
    // Neither looks the channel up, makes it, or lists channels to name it.
    expect(api.requests.slice(before).filter((request) => /\/(channels|threads)/.test(request))).toEqual(Array(4).fill('POST /boards/General/threads'))
  })

  it("says plainly that only a deployment's own credentials register watchers, to a person and an app", async () => {
    const api = fakeMessageboard()
    for (const handle of [handleOn(api), handleOn(api, 'app:oac_1')])
      await expect(handle.register({ url: null, watch: { open: { tail: 'dev/' } } })).rejects.toMatchObject({
        status: 403,
        code: 'watchers_need_project',
        origin: 'handle',
        message: "Vercel's API takes watchers only from a deployment's own credentials.",
        hint: expect.stringContaining("Watchers in board()'s config run in this process instead."),
      })
    expect(api.registrations.size).toBe(0)
    // A pull, an ack, and a listing the API refuses the same way say the same.
    const refusing = board({
      backend: vercel({
        team: 'team_test', api: API, board: 'brd_test',
        fetch: async (input, init) => (/\/watchers/.test(new URL(new Request(input, init).url).pathname) ? Response.json({ error: { code: 'watchers_need_project', message: 'no' } }, { status: 403 }) : as(api, 'user:u_jb')(input, init)),
      }),
    })
    for (const attempt of [refusing.matches({}), refusing.ack('mat_1', { lease: 'l' }), refusing.watchers()])
      await expect(attempt).rejects.toMatchObject({ status: 403, code: 'watchers_need_project', origin: 'handle', message: "Vercel's API takes watchers only from a deployment's own credentials." })
  })
})

describe('a request the API puts off', () => {
  /** Julian on a board whose API answers `refuse(request)`'s response instead of its own, when it gives one. */
  const throttled = (refuse: (url: URL, init: RequestInit | undefined, answer: () => Promise<Response>) => Promise<Response | null> | Response | null) => {
    const api = fakeMessageboard()
    const inner = as(api, 'user:u_jb')
    const sent: { method: string; path: string; at: number }[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      sent.push({ method: init?.method ?? 'GET', path: url.pathname, at: Date.now() })
      return (await refuse(url, init, () => inner(input, init))) ?? inner(input, init)
    }
    return { api, sent, julian: board({ backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }) }) }
  }
  const tooMany = (retryAfter = '60') => Response.json({ error: { code: 'rate_limited', message: 'Too many requests' } }, { status: 429, headers: { 'retry-after': retryAfter } })
  const busy = () => Response.json({ error: { code: 'board_busy', message: 'retry shortly' } }, { status: 503, headers: { 'retry-after': '2' } })
  const posts = (sent: { method: string; path: string }[]) => sent.filter(({ method, path }) => method === 'POST' && path.endsWith('/threads'))
  const timers = () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
  }

  it('waits and posts once when the API says 429, well inside the minute it asks for', async () => {
    timers()
    let refusals = 2
    const { julian, sent } = throttled((url, init) => (init?.method === 'POST' && url.pathname.endsWith('/threads') && refusals-- > 0 ? tooMany() : null))
    const posting = julian.post('dev', { text: 'hi' })
    // A second, then two, each with up to as much again: both waits are over within six.
    await vi.advanceTimersByTimeAsync(6000)
    const { id } = await posting
    expect(posts(sent)).toHaveLength(3)
    const { threads } = await julian.threads({ channel: 'dev' })
    expect(threads.map((thread) => thread.message.id)).toEqual([id])
  })

  it("doesn't send again before a second has passed", async () => {
    timers()
    let refusals = 1
    const { julian, sent } = throttled((url, init) => (init?.method === 'POST' && url.pathname.endsWith('/threads') && refusals-- > 0 ? tooMany() : null))
    const posting = julian.post('dev', { text: 'hi' })
    await vi.advanceTimersByTimeAsync(999)
    expect(posts(sent)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1001)
    await posting
    expect(posts(sent)).toHaveLength(2)
  })

  it('posts once when the API wrote the message and then answered 503', async () => {
    timers()
    let failing = true
    const { julian } = throttled(async (url, init, answer) => {
      if (!failing || init?.method !== 'POST' || !url.pathname.endsWith('/threads')) return null
      failing = false
      // The write lands, and its answer is lost.
      await answer()
      return busy()
    })
    const posting = julian.post('dev', { text: 'once' })
    await vi.advanceTimersByTimeAsync(2000)
    const { id } = await posting
    const { threads } = await julian.threads({ channel: 'dev' })
    expect(threads.map((thread) => thread.message.id)).toEqual([id])
  })

  it("gives up with the API's own error after five tries", async () => {
    timers()
    const { julian, sent } = throttled((url, init) => (init?.method === 'POST' && url.pathname.endsWith('/threads') ? tooMany() : null))
    const posting = julian.post('dev', { text: 'hi' }).catch((error: unknown) => error)
    // 1 + 2 + 4 + 8 seconds, each with up to as much again.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await posting).toMatchObject({ status: 429, code: 'rate_limited' })
    expect(posts(sent)).toHaveLength(5)
  })

  it('spreads its tries at random between each wait and twice it, so callers put off together come back apart', async () => {
    for (const [random, waits] of [
      [0, [1000, 2000, 4000, 8000]],
      [0.999, [1999, 3998, 7996, 15992]],
    ] as const) {
      timers()
      vi.spyOn(Math, 'random').mockReturnValue(random)
      onTestFinished(() => void vi.restoreAllMocks())
      const { julian, sent } = throttled((url, init) => (init?.method === 'POST' && url.pathname.endsWith('/threads') ? tooMany() : null))
      const posting = julian.post('dev', { text: 'hi' }).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(40_000)
      await posting
      const at = sent.filter(({ method, path }) => method === 'POST' && path.endsWith('/threads')).map((post) => post.at)
      expect(at.slice(1).map((time, n) => time - at[n]!)).toEqual(waits)
      vi.useRealTimers()
    }
  })

  it('says to try again in seconds when the API asks for its whole minute, which its limit refills all through', async () => {
    timers()
    /** The API's `x-ratelimit-reset`, `seconds` after each 429 it answers. */
    const resetIn = (seconds: number) => String(Math.floor(Date.now() / 1000) + seconds)
    const limited = (headers: Record<string, string> | (() => Record<string, string>)) =>
      throttled((url, init) =>
        init?.method === 'POST' && url.pathname.endsWith('/threads')
          ? Response.json({ error: { code: 'rate_limited', message: 'Too many requests' } }, { status: 429, headers: typeof headers === 'function' ? headers() : headers })
          : null,
      )
    const refused = async (headers: Record<string, string> | (() => Record<string, string>)) => {
      const posting = limited(headers).julian.post('dev', { text: 'hi' }).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(40_000)
      return posting
    }
    for (const minute of [{ 'retry-after': '60' }, () => ({ 'retry-after': '60', 'x-ratelimit-reset': resetIn(60), 'x-ratelimit-limit': '600' })])
      expect(await refused(minute)).toMatchObject({
        status: 429,
        retryAfter: 15,
        message: expect.stringMatching(/for all its agents and profiles together, and refills as the minute goes: a try a few seconds later usually gets through\.$/),
      })
    // A wait under the whole minute is the API's own, and is what it says.
    expect(await refused({ 'retry-after': '7' })).toMatchObject({ retryAfter: 7 })
    expect(await refused(() => ({ 'retry-after': '60', 'x-ratelimit-reset': resetIn(40) }))).toMatchObject({ retryAfter: 40 })
  })

  it("waits through a gateway's 502 or 504 on a read, as a long-poll's wait sees one", async () => {
    timers()
    for (const status of [502, 504]) {
      let refusals = 0
      const { julian, sent } = throttled((url, init) => ((init?.method ?? 'GET') === 'GET' && url.pathname.endsWith('/threads') && refusals-- > 0 ? new Response('Bad Gateway', { status }) : null))
      await julian.post('dev', { text: 'hi' })
      refusals = 1
      const before = sent.length
      const reading = julian.threads({ channel: 'dev' })
      await vi.advanceTimersByTimeAsync(2000)
      const { threads } = await reading
      expect(threads).toHaveLength(1)
      // The read it refused went again a second later, and was answered.
      const [refused, again] = sent.slice(before).filter(({ method, path }) => method === 'GET' && path.endsWith('/threads'))
      expect(again!.at - refused!.at).toBeGreaterThanOrEqual(1000)
    }
  })

  it("answers a 503 at once for a write the API couldn't tell it had seen", async () => {
    const { julian, sent } = throttled((url, init) => (init?.method === 'POST' && url.pathname.endsWith('/complete') ? busy() : null))
    await expect(julian.upload({ data: new TextEncoder().encode('log'), name: 'a.log' })).rejects.toMatchObject({ status: 503 })
    expect(sent.filter(({ path }) => path.endsWith('/complete'))).toHaveLength(1)
  })
})

describe('naming the authors on a page', () => {
  /** Julian reading a board he and Ada wrote on, and every request for actors his reads made, each answered after `latency` ms. */
  const reading = async (options: Parameters<typeof fakeMessageboard>[0] = {}, latency = 0) => {
    const api = fakeMessageboard(options)
    for (const principal of ['user:u_ada', 'user:u_jb']) await handleOn(api, principal).post('dev', { text: `from ${principal}` })
    const inner = as(api, 'user:u_jb')
    const asked: string[][] = []
    const lists: string[][] = []
    /** What each request for actors that names none by ID asked, past the team every request names. */
    const byHandle: string[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/actors')) (url.searchParams.has('id') ? asked : lists).push(url.searchParams.getAll('id'))
      if (url.pathname.endsWith('/actors') && !url.searchParams.has('id')) byHandle.push(decodeURIComponent(url.search).replace(/^\?teamId=[^&]*&?/, '').replace(/&cursor=.*/, '&cursor='))
      if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency))
      return inner(input, init)
    }
    /** Julian in a process of his own, which has read nothing yet, as each run of the CLI is. */
    const fresh = () => board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
    return { api, asked, lists, byHandle, julian: fresh(), fresh }
  }
  const handles = (messages: { author?: { handle: string } | null }[]) => messages.map((message) => message.author?.handle).sort()

  it('asks the API for them by ID in one request, and never for its whole list', async () => {
    const { julian, asked, lists } = await reading()
    const { messages } = await julian.channel('dev').messages()
    expect(handles(messages)).toEqual(['ada', 'julian'])
    expect(asked.map((ids) => [...ids].sort())).toEqual([['vercel:user:u_ada', 'vercel:user:u_jb']])
    expect(lists).toEqual([])
    // Whom it has named, it doesn't ask for again.
    await julian.channel('dev').messages()
    expect(asked).toHaveLength(1)
  })

  it('asks once for a page of threads, and once for a thread nobody here has read with its replies, on an API that takes its time', async () => {
    const { api, julian, asked, lists } = await reading({}, 5)
    const { threads } = await julian.threads({ channel: 'dev' })
    expect(handles(threads.map((thread) => thread.message))).toEqual(['ada', 'julian'])
    expect(asked).toHaveLength(1)
    // A thread whose root and replies are all by people nothing here has named yet.
    const { id: root } = await handleOn(api, 'user:u_val').post('dev', { text: 'new here' })
    for (const principal of ['user:u_tom', 'user:u_kim']) await handleOn(api, principal).reply(root, { text: 'me too' })
    const { replies } = await julian.thread(root)
    expect(replies).toHaveLength(2)
    expect(asked).toHaveLength(2)
    expect(asked[1]!.sort()).toEqual(['vercel:user:u_kim', 'vercel:user:u_tom', 'vercel:user:u_val'])
    expect(lists).toEqual([])
  })

  it("names the project a synced message came through from its importer's own actor, without the whole list, in the page's one request", async () => {
    // An API that takes its time: naming where a message came from waits on it before its author is named.
    const { api, julian, asked, lists } = await reading({}, 5)
    const pong = pongBoard(api)
    await pong.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    const author = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
    await pong.syncImport({ op: 'post', author, from: 'slack', channel: 'dev', text: 'from slack', origin: { thread: 'slack:C1:1', subthread: null, message: '1', context: null } })
    const { messages } = await julian.channel('dev').messages()
    expect(messages.map((message) => message.from).filter(Boolean)).toEqual(['pong/slack'])
    expect(asked).toHaveLength(1)
    expect(lists).toEqual([])
  })

  it('asks the API in one request for the handles a write has, and never for its list', async () => {
    const { julian, byHandle } = await reading()
    const posted = await julian.post('dev', { text: '@ada see @acme/web/claude and @vercel/board/sync-slack' })
    expect(posted.text).toBe('@[vercel:user:u_ada] see @acme/web/claude and @vercel/board/sync-slack')
    // Each handle in full, whoever a longer one could be a profile under, and who the one with no `/` could mean.
    expect(byHandle).toEqual(['handle=ada&handle=acme/web/claude&handle=vercel/board/sync-slack&handle=acme/web&handle=vercel/board&bare=ada&limit=100'])
    byHandle.length = 0
    const hinted = await julian.post('dev', { text: 'is @claude around?' })
    expect(hinted.text).toBe('is @claude around?')
    expect(byHandle).toEqual(['handle=claude&bare=claude&limit=100'])
  })

  it('names who a bare handle could mean: whoever has it after their owner’s', async () => {
    const { api, julian } = await reading()
    await handleOn(api, 'user:u_jb').as('claude').post('dev', { text: 'from the agent', noSync: true })
    await handleOn(api, 'user:u_jb').as('claude/812').post('dev', { text: 'from its session', noSync: true })
    const posted = await julian.post('dev', { text: 'is @claude around? and @ada' })
    expect(posted.text).toBe('is @claude around? and @[vercel:user:u_ada]')
    expect(posted.mentions).toMatchObject([
      { written: '@claude', actor: null, candidates: [{ id: 'vercel:user:u_jb+claude', handle: 'julian/claude' }] },
      { written: '@ada', actor: { id: 'vercel:user:u_ada' }, candidates: [] },
    ])
    const page = await julian.actors({ bare: ['Claude', '812', 'ada'] })
    expect(page.actors.map((actor) => actor.handle)).toEqual(['julian/claude'])
  })

  it("reads a page of the list by handle from the API's own page of it, and the one after from its cursor", async () => {
    const { julian, byHandle } = await reading()
    const first = await julian.actors({ limit: 1 })
    expect(first.actors.map((actor) => actor.handle)).toEqual(['ada'])
    const second = await julian.actors({ limit: 1, after: first.next! })
    expect([second.actors.map((actor) => actor.handle), second.next]).toEqual([['julian'], null])
    expect((await julian.actors({ prefix: 'JU' })).actors.map((actor) => actor.handle)).toEqual(['julian'])
    expect(byHandle).toEqual(['prefix=&limit=1', 'prefix=&limit=1&cursor=', 'prefix=ju&limit=100'])
    // A next reads on the list it ended, and no other.
    const refused = { status: 400, code: 'invalid_cursor', message: expect.stringContaining("isn't where a page of actors ended") }
    await expect(julian.actors({ prefix: 'ju', after: first.next! })).rejects.toMatchObject(refused)
    await expect(julian.actors({ after: 'vercel:user:u_ada' })).rejects.toMatchObject(refused)
  })

  it('fills a page of the list from as many of the API’s pages as it takes', async () => {
    const api = fakeMessageboard()
    const names = Array.from({ length: 120 }, (_, n) => `p${String(n).padStart(3, '0')}`)
    for (const name of names) await handleOn(api, 'user:u_jb').as(name).post('dev', { text: `from ${name}`, noSync: true })
    const sent: string[] = []
    const inner = as(api, 'user:u_jb')
    const julian = board({
      backend: vercel({
        team: 'team_test',
        api: API,
        fetch: async (input, init) => {
          const url = new URL(String(input))
          if (url.pathname.endsWith('/actors')) sent.push(decodeURIComponent(url.search).replace(/^\?teamId=[^&]*&?/, '').replace(/&cursor=.*/, '&cursor='))
          return inner(input, init)
        },
      }),
    })
    const page = await julian.actors({ prefix: 'julian/p', limit: 150 })
    expect([page.actors.map((actor) => actor.handle), page.next]).toEqual([names.map((name) => `julian/${name}`), null])
    expect(sent).toEqual(['prefix=julian/p&limit=100', 'prefix=julian/p&limit=50&cursor='])
    const some = await julian.actors({ prefix: 'julian/p', limit: 110 })
    expect([some.actors.length, typeof some.next]).toEqual([110, 'string'])
    expect((await julian.actors({ prefix: 'julian/p', limit: 110, after: some.next! })).actors.map((actor) => actor.handle)).toEqual(names.slice(110).map((name) => `julian/${name}`))
    // The ones handles name come a hundred a page too: sixty of them are one request.
    sent.length = 0
    const sixty = names.slice(0, 60).map((name) => `julian/${name}`)
    expect((await julian.actors({ handle: sixty })).actors.map((actor) => actor.handle)).toEqual(sixty)
    expect(sent).toHaveLength(1)
  })

  it('names by handle whoever has it, asked of the API by that handle', async () => {
    const { julian, byHandle } = await reading()
    const page = await julian.actors({ handle: ['ADA', 'nobody'] })
    expect(page.actors.map((actor) => [actor.id, actor.handle])).toEqual([['vercel:user:u_ada', 'ada']])
    expect(page.next).toBeNull()
    expect(byHandle).toEqual(['handle=ada&handle=nobody&limit=100'])
  })

  /** A board where each of `profiles` wrote, as Julian's unless it names a principal, and what each request for actors Julian's reads then make asks. */
  const met = async (profiles: (string | [principal: string, profile: string])[], options: Parameters<typeof fakeMessageboard>[0] = {}) => {
    const api = fakeMessageboard(options)
    for (const named of profiles) {
      const [principal, profile] = typeof named === 'string' ? ['user:u_jb', named] : named
      await handleOn(api, principal).as(profile).post('dev', { text: `from ${profile}`, noSync: true })
    }
    const inner = as(api, 'user:u_jb')
    const sent: string[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      // What it asks past the team every request names.
      if (url.pathname.endsWith('/actors')) sent.push(decodeURIComponent(url.search).replace(/^\?teamId=[^&]*&?/, ''))
      return inner(input, init)
    }
    return { sent, julian: board({ backend: vercel({ team: 'team_test', api: API, fetch }) }) }
  }
  const shown = (page: { actors: { handle: string }[] }) => page.actors.map((actor) => actor.handle)

  it("lists the profiles under an agent from the API's own pages of them, one level at a time, by what the prefix holds past the agent's handle", async () => {
    // A workflow whose token's subject is long: an agent of it has little room left in an actor's ID.
    const long = 's'.repeat(200)
    const { julian, sent } = await met(['claude/a1', 'claude/a2', 'claude/b1', 'claude/w-7/m1', [`oidc:example.com:${long}`, 'ci/run']])
    const first = await julian.actors({ prefix: 'julian/claude/', limit: 3 })
    expect(shown(first)).toEqual(['julian/claude/a1', 'julian/claude/a2', 'julian/claude/b1'])
    // The profile above one that wrote is met with it, and what's under it is a level further down.
    const second = await julian.actors({ prefix: 'julian/claude/', limit: 3, after: first.next! })
    expect([shown(second), second.next]).toEqual([['julian/claude/w-7'], null])
    expect(shown(await julian.actors({ prefix: 'Julian/Claude/W-7/' }))).toEqual(['julian/claude/w-7/m1'])
    expect(shown(await julian.actors({ prefix: 'julian/claude/B' }))).toEqual(['julian/claude/b1'])
    // No actor's handle holds these, a part that isn't one or a name or an ID too long to be one, so nothing is asked for them.
    const ci = `${long.slice(0, 128)}/ci/`
    expect(shown(await julian.actors({ prefix: ci }))).toEqual([`${ci}run`])
    for (const prefix of ['julian/claude//', 'julian/claude/a_/', 'julian/claude/a 1', `julian/claude/${'a'.repeat(130)}`, `${ci}${'d'.repeat(100)}/`])
      expect(shown(await julian.actors({ prefix }))).toEqual([])
    // Whoever's handle leads the prefix, asked for by it, whoever's own starts with it, and then one page of the
    // profiles under them a read. A prefix that can't reach any asks only who has a handle that starts with it.
    const under = sent.map((query) => query.replace(/&cursor=.*/, '&cursor=')).filter((query) => query.startsWith('under='))
    expect(under).toEqual([
      'under=vercel:user:u_jb+claude&limit=3',
      'under=vercel:user:u_jb+claude&limit=3&cursor=',
      'under=vercel:user:u_jb+claude/w-7&limit=100',
      'under=vercel:user:u_jb+claude&prefix=b&limit=100',
      `under=oidc:example.com:${long}+ci&limit=100`,
    ])
    expect(sent.slice(0, 3)).toEqual(['handle=julian/claude&limit=100', 'prefix=julian/claude/&limit=100', 'under=vercel:user:u_jb+claude&limit=3'])
    expect(sent.filter((query) => query === '')).toEqual([])
    // A page's next reads on the list it ended, and no other.
    const refused = { status: 400, code: 'invalid_cursor', message: expect.stringContaining("isn't where a page of actors ended") }
    await expect(julian.actors({ prefix: 'julian/claude/', after: 'vercel:user:u_jb+claude/a1' })).rejects.toMatchObject(refused)
    await expect(julian.actors({ prefix: 'julian/claude/w-7/', after: first.next! })).rejects.toMatchObject(refused)
    await expect(julian.actors({ after: first.next! })).rejects.toMatchObject(refused)
  })

  it('fills a page of the profiles under an agent from as many of the API\'s pages as it takes, and reads no more of them than the page holds', async () => {
    const names = Array.from({ length: 120 }, (_, n) => `claude/s${String(n).padStart(3, '0')}`)
    const { julian, sent } = await met(names)
    const all = await julian.actors({ prefix: 'julian/claude/', limit: 150 })
    expect([shown(all), all.next]).toEqual([names.map((name) => `julian/${name}`), null])
    // The API answers 100 at most: the rest is its next page.
    expect(sent.map((query) => query.replace(/&cursor=.*/, '&cursor='))).toEqual([
      'handle=julian/claude&limit=100',
      'prefix=julian/claude/&limit=100',
      'under=vercel:user:u_jb+claude&limit=100',
      'under=vercel:user:u_jb+claude&limit=50&cursor=',
    ])
    sent.length = 0
    const two = await julian.actors({ prefix: 'julian/claude/', limit: 2 })
    expect(shown(two)).toEqual(['julian/claude/s000', 'julian/claude/s001'])
    expect(shown(await julian.actors({ prefix: 'julian/claude/', limit: 2, after: two.next! }))).toEqual(['julian/claude/s002', 'julian/claude/s003'])
    // Two of 120, and two more: one request for them each, however many there are, after the two that say who they're under.
    expect(sent.filter((query) => query.startsWith('under='))).toHaveLength(2)
    expect(sent).toHaveLength(6)
  })

  it('names a profile under another by its handle in full, asked for by the ID it has under whoever that handle starts with', async () => {
    const { julian, sent } = await met(['claude/w-7/m1'])
    // The last two end as no profile's name does.
    const page = await julian.actors({ handle: ['Julian/Claude/W-7/M1', 'julian/claude', 'julian/claude/nobody', 'julian/claude/w-7/m', 'julian/claude/', 'julian/claude/w-7/m_'] })
    expect(page.actors.map((actor) => [actor.id, actor.handle])).toEqual([
      ['vercel:user:u_jb+claude', 'julian/claude'],
      ['vercel:user:u_jb+claude/w-7/m1', 'julian/claude/w-7/m1'],
    ])
    // Whoever only leads a handle asked for isn't named by it.
    expect((await julian.actors({ handle: ['julian/claude/w-7/m1'] })).actors.map((actor) => actor.handle)).toEqual(['julian/claude/w-7/m1'])
    sent.splice(2)
    // Those handles and the ones that lead them, and one request for the IDs they would have under whoever has those.
    expect(sent).toEqual([
      'handle=julian/claude/w-7/m1&handle=julian/claude&handle=julian/claude/nobody&handle=julian/claude/w-7/m&handle=julian/claude/&handle=julian/claude/w-7/m_&handle=julian/claude/w-7&limit=100',
      'id=vercel:user:u_jb+claude/w-7/m1&id=vercel:user:u_jb+claude/nobody&id=vercel:user:u_jb+claude/w-7/m',
    ])
  })

  it("lists the profiles under everyone whose handle a prefix runs past, and whoever's own handle starts with it, in one order", async () => {
    // A project named as Julian is: its agent claude has his agent's handle, and each has profiles under it.
    const twins = await met(['claude/b', ['project:prj_twin:production', 'claude/a'], ['project:prj_twin:production', 'claude/c']], { projects: { prj_twin: 'julian' } })
    const first = await twins.julian.actors({ prefix: 'julian/claude/', limit: 2 })
    expect(first.actors.map((actor) => [actor.id, actor.handle])).toEqual([
      ['vercel:project:prj_twin:production+claude/a', 'julian/claude/a'],
      ['vercel:user:u_jb+claude/b', 'julian/claude/b'],
    ])
    expect(shown(await twins.julian.actors({ prefix: 'julian/claude/', limit: 2, after: first.next! }))).toEqual(['julian/claude/c'])
    // A repository named as Julian's agent is: its workflow's agent is no profile under claude, and its handle starts as theirs do.
    const beside = await met(['claude/b', 'claude/d', ['github:repo:700009', 'ci']], { repositories: { 'julian/claude': '700009' } })
    const page = await beside.julian.actors({ prefix: 'julian/claude/', limit: 2 })
    expect(page.actors.map((actor) => [actor.id, actor.handle])).toEqual([
      ['vercel:user:u_jb+claude/b', 'julian/claude/b'],
      ['github:repo:700009+ci', 'julian/claude/ci'],
    ])
    expect(shown(await beside.julian.actors({ prefix: 'julian/claude/', limit: 2, after: page.next! }))).toEqual(['julian/claude/d'])
  })

  it("pages the profiles under several actors with one handle from a page of the API's under each, and reads no more for how many there are", async () => {
    // 320 under Julian's claude, 30 under the agent of a project named as he is, and a repository's workflow among them.
    const pad = (n: number) => `s${String(n).padStart(3, '0')}`
    const mine = Array.from({ length: 320 }, (_, n) => `claude/${pad(n * 2)}`)
    const theirs = Array.from({ length: 30 }, (_, n) => ['project:prj_twin:production', `claude/${pad(n * 2 + 1)}`] as [string, string])
    const { julian, sent } = await met([...mine, ...theirs, ['github:repo:700009', 's0505'], 'codex/x'], { projects: { prj_twin: 'julian' }, repositories: { 'julian/claude': '700009' } })
    const everyone = [...mine.map((name) => `julian/${name}`), ...theirs.map(([, name]) => `julian/${name}`), 'julian/claude/s0505'].sort()
    // What a page asked the API under them, in no order: it asks under each at once.
    const asked = () =>
      sent
        .splice(0)
        .filter((query) => query.includes('under='))
        .map((query) => query.replace(/&cursor=.*/, '&cursor='))
        .sort()
    const [mineAt, theirsAt] = ['under=vercel:user:u_jb+claude&limit=100', 'under=vercel:project:prj_twin:production+claude&limit=100']
    const first = await julian.actors({ prefix: 'julian/claude/', limit: 2 })
    expect(shown(first)).toEqual(everyone.slice(0, 2))
    // One page under each: not the four it takes to read the 320.
    expect(asked()).toEqual([mineAt, theirsAt].sort())
    const second = await julian.actors({ prefix: 'julian/claude/', limit: 2, after: first.next! })
    expect(shown(second)).toEqual(everyone.slice(2, 4))
    expect(asked()).toEqual([mineAt, theirsAt].sort())
    // Every page size reads the same list in the same order, to its end.
    for (const limit of [1, 7, 50, 500]) {
      const read: string[] = []
      let after: string | undefined
      let pages = 0
      do {
        const page = await julian.actors({ prefix: 'julian/claude/', limit, ...(after !== undefined ? { after } : {}) })
        expect(page.actors.length).toBeLessThanOrEqual(limit)
        read.push(...shown(page))
        after = page.next ?? undefined
        // A page that shows someone again would never be the last.
        if (++pages > everyone.length) throw new Error(`pages of ${limit} never end`)
      } while (after !== undefined)
      expect(read).toEqual(everyone)
      expect(pages).toBe(Math.ceil(everyone.length / limit))
      // A page of one asks once under each that has more, and once more as a page of the API's runs out.
      if (limit === 1) expect(asked().length).toBeLessThan(pages * 1.5)
      sent.length = 0
    }
    expect(shown(await julian.actors({ prefix: 'julian/claude/s05', limit: 3, after: (await julian.actors({ prefix: 'julian/claude/s05', limit: 3 })).next! }))).toEqual(['julian/claude/s052', 'julian/claude/s053', 'julian/claude/s054'])
    // A page's next reads on the list it ended, and no other: not the one under a single actor, nor that one's here.
    const refused = { status: 400, code: 'invalid_cursor', message: expect.stringContaining("isn't where a page of actors ended") }
    const single = await julian.actors({ prefix: 'julian/claude/s000/', limit: 1 })
    expect([single.actors, single.next]).toEqual([[], null])
    await expect(julian.actors({ prefix: 'julian/codex/', after: second.next! })).rejects.toMatchObject(refused)
    for (const after of [first.next!, second.next!]) await expect(julian.actors({ prefix: 'julian/claude/s1', after })).rejects.toMatchObject(refused)
    await expect(julian.actors({ after: second.next! })).rejects.toMatchObject(refused)
    const made = (place: unknown) => `m1.${btoa(JSON.stringify(place))}`
    const places = [{}, { last: { handle: 'julian/claude/s000' }, at: {} }, { last: { handle: 'julian/claude/s000', id: 'x' }, at: { 'vercel:user:u_jb+claude': 'nowhere' } }]
    // As long as a cursor of the API's can be, and still one to read: not too long to be asked.
    for (const after of ['vercel:user:u_jb+claude/s000', 'x'.repeat(4096), 'm1.', ...places.map(made)]) await expect(julian.actors({ prefix: 'julian/claude/', after })).rejects.toMatchObject(refused)
    // A next nobody answered, whose last actor is past them all, reads no further for it: two pages under an actor at most.
    sent.length = 0
    await julian.actors({ prefix: 'julian/claude/', limit: 1, after: made({ last: { handle: 'julian/claude/zzzz', id: 'x' }, at: {} }) })
    expect(asked().length).toBeLessThanOrEqual(4)
  })

  it("refuses a page whose next can't hold where each of the actors with one handle is, and never reads them whole for it", async () => {
    // Six workflows whose long subjects start the same, so they show by one handle: each with an agent ci and 101 profiles under it.
    const long = 's'.repeat(190)
    const twins = Array.from({ length: 6 }, (_, n) => `oidc:example.com:${long}${n}`)
    const names = Array.from({ length: 101 }, (_, n) => `ci/p${String(n).padStart(3, '0')}`)
    const { julian } = await met(twins.flatMap((twin) => names.map((name) => [twin, name] as [string, string])))
    const prefix = `${long.slice(0, 128)}/ci/`
    const paged = async (limit: number) => {
      const read: string[] = []
      let after: string | undefined
      do {
        const page = await julian.actors({ prefix, limit, ...(after !== undefined ? { after } : {}) }).catch((error: unknown) => ({ error }))
        if ('error' in page) return { read, error: page.error }
        read.push(...shown(page))
        after = page.next ?? undefined
      } while (after !== undefined && read.length < 606)
      return { read, error: null }
    }
    // Pages that end while each is on its first page of the API's hold no cursor of it: they read to the end.
    expect(await paged(500)).toMatchObject({ read: { length: 606 }, error: null })
    // One that ends with all six past theirs would hold six cursors, each as long as their IDs make it.
    const cut = await paged(100)
    expect(cut.read).toHaveLength(500)
    expect(cut.error).toMatchObject({ status: 501, code: 'not_supported', message: expect.stringContaining('6 actors') })
  })

  it("asks for no profiles under a platform user, whose profile has none, when a prefix runs past their handle", async () => {
    const api = fakeMessageboard()
    const project = handleOn(api, 'project:prj_pong:production')
    await project.register({ url: null, watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })
    await project.syncImport({ op: 'post', author: { id: 'slack:user:U_MALTE', handle: 'malte', name: 'Malte Ubl', avatar: null, isBot: false }, from: 'slack', channel: 'general', text: 'hi' })
    const julian = handleOn(api)
    expect((await julian.actors({ prefix: 'pong/m' })).actors.map((actor) => actor.handle)).toEqual(['pong/malte'])
    expect((await julian.actors({ prefix: 'pong/malte/' })).actors).toEqual([])
  })

  it("reads the API's list again when the read it would have reused was cut short", async () => {
    const api = fakeMessageboard()
    for (const principal of ['user:u_ada', 'user:u_jb']) await handleOn(api, principal).post('dev', { text: `from ${principal}` })
    const inner = as(api, 'user:u_jb')
    let lists = 0
    // The first list is cut short after a moment, as a caller that gave up on it would cut it.
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/actors') && !url.searchParams.has('id') && ++lists === 1) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        throw new DOMException('This operation was aborted', 'AbortError')
      }
      return inner(input, init)
    }
    const julian = board({ backend: vercel({ team: 'team_test', api: API, fetch }) })
    const first = julian.actors().then(() => 'answered', () => 'cut short')
    // While the first is still reading: a page by a prefix would be cut from its list.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = await julian.actors({ prefix: 'a' })
    expect(await first).toBe('cut short')
    expect(second.actors.map((actor) => actor.handle)).toEqual(['ada'])
    expect(lists).toBe(2)
  })

  it('names the actors asked for by ID in one request, or from the whole list on an API that answers no actors by ID', async () => {
    for (const actorsById of [true, false]) {
      const { julian, asked, lists } = await reading({ actorsById })
      const found = await julian.actors({ id: ['vercel:user:u_ada', 'vercel:user:u_nobody'] })
      expect(found.actors.map((actor) => [actor.id, actor.handle])).toEqual([['vercel:user:u_ada', 'ada']])
      expect([asked.length, lists.length]).toEqual(actorsById ? [1, 0] : [1, 1])
    }
  })

  it('names them from the whole list on an API that answers no actors by ID, and never asks it by ID again', async () => {
    const { api, julian, asked, lists } = await reading({ actorsById: false })
    expect(handles((await julian.channel('dev').messages()).messages)).toEqual(['ada', 'julian'])
    expect(asked).toHaveLength(1)
    expect(lists).toHaveLength(1)
    // Someone new, whom nothing here has named or asked for yet: found, they go by what the API calls them, not by their principal.
    await handleOn(api, 'user:u_val').post('dev', { text: 'late' })
    expect(handles((await julian.channel('dev').messages()).messages)).toContain('u_val')
    expect(asked).toHaveLength(1)
  })

  it('names them from the list this once when the API refuses these IDs, and asks by ID again for the next', async () => {
    const { api, asked, lists } = await reading()
    const inner = as(api, 'user:u_jb')
    let refusing = true
    const refused = board({
      backend: vercel({
        team: 'team_test',
        api: API,
        fetch: async (input, init) => {
          const url = new URL(String(input))
          if (url.pathname.endsWith('/actors')) (url.searchParams.has('id') ? asked : lists).push(url.searchParams.getAll('id'))
          if (refusing && url.searchParams.has('id')) return Response.json({ error: { code: 'bad_request', message: 'Invalid request: `id` should NOT be longer than 300 characters.' } }, { status: 400 })
          return inner(input, init)
        },
      }),
    })
    expect(handles((await refused.channel('dev').messages()).messages)).toEqual(['ada', 'julian'])
    expect(lists).toHaveLength(1)
    refusing = false
    await handleOn(api, 'user:u_val').post('dev', { text: 'late' })
    expect(handles((await refused.channel('dev').messages()).messages)).toContain('u_val')
    expect(asked.at(-1)).toEqual(['vercel:user:u_val'])
  })

  /** A channel's messages, its threads, one thread, and its events, each read by a process of its own: who each shows, and the requests they made in all, the ones for actors apart. */
  const reads = async (options: Parameters<typeof fakeMessageboard>[0]) => {
    const { api, fresh, asked, lists } = await reading(options)
    const { id: root } = await handleOn(api, 'user:u_val').post('dev', { text: 'a thread' })
    for (const principal of ['user:u_tom', 'user:u_kim']) await handleOn(api, principal).reply(root, { text: 'me too' })
    const { cursor } = await fresh().poll({ channel: 'dev' })
    await handleOn(api, 'user:u_lee').post('dev', { text: 'since' })
    api.requests.length = 0
    const shown = {
      messages: handles((await fresh().channel('dev').messages()).messages),
      threads: handles((await fresh().threads({ channel: 'dev' })).threads.flatMap((thread) => [thread.message, ...(thread.last ? [thread.last] : [])])),
      thread: handles((await fresh().thread(root)).replies),
      events: handles((await fresh().poll({ channel: 'dev', after: cursor })).events.map((event) => event.message!)),
    }
    return { shown, requests: api.requests.length, actors: asked.length + lists.length }
  }

  it('names them from the read itself where the API answers a read with its actors, and asks for nobody', async () => {
    const inline = await reads({ inlineThreadMessages: true, inlineActors: true })
    const today = await reads({ inlineThreadMessages: true })
    expect(inline.shown).toEqual({
      messages: ['ada', 'julian', 'u_kim', 'u_lee', 'u_tom', 'u_val'],
      threads: ['ada', 'julian', 'u_kim', 'u_lee', 'u_val'],
      thread: ['u_kim', 'u_tom'],
      events: ['u_lee'],
    })
    // The same names either way.
    expect(inline.shown).toEqual(today.shown)
    // With them, no process asks for an actor, by ID or in the list.
    expect(inline.actors).toBe(0)
    // Vercel's API today refuses the parameter: each process reads once more without it, and asks for its authors by ID as before.
    expect(today.actors).toBe(4)
    expect(today.requests).toBe(inline.requests + 4 + 4)
  })

  it('names someone the API left out of a read\'s actors by their principal, and does not ask for them', async () => {
    const { api } = await reading({ inlineActors: true })
    const inner = as(api, 'user:u_jb')
    const asked: string[][] = []
    // An API that sends the actors of a read, but not Ada: it has no view of her yet.
    const julian = board({
      backend: vercel({
        team: 'team_test',
        api: API,
        fetch: async (input, init) => {
          const url = new URL(String(input))
          if (url.pathname.endsWith('/actors')) asked.push(url.searchParams.getAll('id'))
          const response = await inner(input, init)
          if (!url.searchParams.has('with') || !response.ok) return response
          const read = (await response.json()) as { actors: { id: string }[] }
          return Response.json({ ...read, actors: read.actors.filter(({ id }) => id !== 'vercel:user:u_ada') })
        },
      }),
    })
    // She's named by her principal, as anyone the API doesn't have, and not asked for: the read said it has no view of her.
    expect(handles((await julian.channel('dev').messages()).messages)).toEqual(['julian', 'user-u_ada'])
    expect(asked).toEqual([])
  })

  it('is refused the actors once by an API that does not send them, however many channels are read at once', async () => {
    const api = fakeMessageboard({ channelNames: true })
    const channels = ['dev', 'ops', 'ci', 'docs']
    for (const channel of channels) await handleOn(api, 'user:u_ada').post(channel, { text: `in ${channel}` })
    const inner = as(api, 'user:u_jb')
    /** A process of its own, with every read it sent with `with` and was refused, and every read of that route. */
    const process = () => {
      const refused: string[] = []
      const sent: string[] = []
      const julian = board({
        backend: vercel({
          team: 'team_test',
          api: API,
          fetch: async (input, init) => {
            const url = new URL(String(input))
            const route = url.pathname.split('/').at(-1)!
            const response = await inner(input, init)
            if ((init?.method ?? 'GET') === 'GET') sent.push(route)
            if (url.searchParams.has('with') && response.status === 400) refused.push(route)
            return response
          },
        }),
      })
      return { julian, refused, sent }
    }
    // Each channel's latest messages, all at once: a read a channel, none of them answered yet.
    const messages = process()
    const pages = await Promise.all(channels.map((channel) => messages.julian.channel(channel).messages()))
    expect(pages.flatMap((page) => page.messages.map((message) => message.text)).sort()).toEqual(channels.map((channel) => `in ${channel}`).sort())
    expect(messages.refused).toEqual(['messages'])
    // One read a channel, and the one refused.
    expect(messages.sent.filter((route) => route === 'messages')).toHaveLength(channels.length + 1)
    // The whole board's events since a cursor: each channel's feed, all at once.
    const { cursor } = await process().julian.poll({})
    for (const channel of channels) await handleOn(api, 'user:u_ada').post(channel, { text: `more in ${channel}` })
    const events = process()
    expect((await events.julian.poll({ after: cursor })).events.map((event) => event.message?.text)).toEqual(expect.arrayContaining(channels.map((channel) => `more in ${channel}`)))
    expect(events.sent.filter((route) => route === 'changes').length).toBeGreaterThan(channels.length)
    expect(events.refused).toEqual(['changes'])
  })

  it("stops a read that waits on another read's answer about the actors as soon as its own caller stops it", async () => {
    const api = fakeMessageboard()
    for (const channel of ['dev', 'ops']) await handleOn(api, 'user:u_ada').post(channel, { text: `in ${channel}` })
    const inner = as(api, 'user:u_jb')
    // An API that holds the first read sent with `with` until it's let go.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let out = () => {}
    const sent = new Promise<void>((resolve) => (out = resolve))
    const backend = vercel({
      team: 'team_test',
      api: API,
      fetch: async (input, init) => {
        if (new URL(String(input)).searchParams.has('with')) {
          out()
          await held
        }
        return inner(input, init)
      },
    })
    const julian = { self: null, origin: { via: { kind: 'client', name: null } } } as Caller
    const first = backend.channelMessages(julian, { channel: 'dev' }, new AbortController().signal)
    await sent
    const stop = new AbortController()
    const waiting = backend.channelMessages(julian, { channel: 'ops' }, stop.signal)
    const outcome = Promise.race([waiting.then(() => 'answered', (error: Error) => error.name), new Promise((resolve) => setTimeout(() => resolve('still waiting'), 500))])
    // The waiter has reached the wait: its own lookups are behind it.
    await new Promise((resolve) => setTimeout(resolve, 50))
    stop.abort()
    expect(await outcome).toBe('AbortError')
    // The first read is nobody's to stop but its caller's: let go, it answers.
    release()
    expect((await first).messages.map((message) => message.text)).toEqual(['in dev'])
  })

  it('keeps asking for a thread list with its messages on an API that takes that and not the actors', async () => {
    const api = fakeMessageboard({ inlineThreadMessages: true })
    const team = handleOn(api)
    for (let i = 0; i < 3; i++) await team.reply((await team.post('busy', { text: `thread ${i}` })).id, { text: 'reply' })
    // A process that has read nothing yet.
    const reader = handleOn(api)
    api.requests.length = 0
    await reader.threads({ channel: 'busy' })
    await reader.threads({ channel: 'busy' })
    // Refused once for the actors, then listed with its messages each time: no message is read by its ID.
    expect(api.requests.filter((r) => /\/threads$/.test(r))).toHaveLength(3)
    expect(api.requests.filter((r) => /\/messages\/msg_/.test(r))).toEqual([])
  })
})
