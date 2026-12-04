import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack, type SlackEvent } from '../src/sync/slack.ts'
import { github, repos } from '../src/sync/github.ts'
import { chatSdk } from '../src/sync/chat-sdk.ts'
import { channels, type SyncFn } from '../src/sync/fn.ts'
import type { PersonOf } from '../src/sync/provider.ts'
import type { Middleware } from '../src/server/index.ts'
import type { Can } from '../src/access/index.ts'
import { BOARD_URL, caller, deploymentToken, personToken, testBoard } from './harness.ts'
import { fakePlatform } from './sync-fixtures.ts'

type Kept = { id: string; text: string; by: { actor: string; principal: string }; author: { kind: string; name: string; person?: string; via?: { name: string | null } } | null }
type Known = { id: string; kind: string; person?: string }

const read = async (call: ReturnType<typeof caller>, channel: string) => (await call('GET', `/messages?channel=${channel}`)).body.messages as Kept[]
const actors = async (call: ReturnType<typeof caller>) => (await call('GET', '/actors')).body.actors as Known[]
const julianOn = async (fetch: (request: Request) => Promise<Response>) => caller(fetch, await personToken('julian'), {})

/** Julian, as the board names whoever his token verifies. */
const JULIAN = 'vercel:user:u_julian'

describe('a sync that says which person a platform user is', () => {
  afterEach(() => vi.restoreAllMocks())

  /** Slack's own people, as `users.info` answers for them. */
  const USERS: Record<string, object> = {
    U_ADA: { id: 'U_ADA', name: 'ada', real_name: 'Ada', profile: { display_name: 'ada', real_name: 'Ada' } },
    U_GRACE: { id: 'U_GRACE', name: 'grace', real_name: 'Grace Hopper', profile: { display_name: 'grace', real_name: 'Grace Hopper' } },
  }

  /**
   * A board that mirrors Slack's C1 as `firehose`, or as `sync` says, through the real Slack
   * adapter, whose sync says who a Slack user is with `person`. `says` delivers a signed webhook
   * of a message there, by a user or, with `change`, as Slack shapes one by an app.
   */
  function mirrored(person: PersonOf, { key = 'slack', middleware = [], sync = 'firehose' }: { key?: string; middleware?: Middleware[]; sync?: string | SyncFn<SlackEvent> } = {}) {
    const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret' }
    vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown, options: unknown) => {
      const given = (options ?? {}) as { user?: string }
      if (method === 'users.info') return USERS[given.user ?? ''] ? { ok: true, user: USERS[given.user!] } : Promise.reject(new Error('user_not_found'))
      if (method === 'auth.test') return { ok: true, user_id: 'U_BOT', bot_id: 'B_BOT', team_id: 'T1' }
      if (method === 'conversations.replies') return { ok: true, messages: [] }
      throw new Error(`Unexpected Slack API call: ${method}`)
    })
    const board = testBoard({ sync: { [key]: slack({ adapter: createSlackAdapter(config), person }, channels({ C1: sync })) }, middleware })
    const says = async (user: string, ts: string, text: string, change?: Record<string, unknown>) => {
      const timestamp = String(Math.floor(Date.now() / 1000))
      const event = change ? { ts, ...change } : { user, ts, text }
      const body = JSON.stringify({ type: 'event_callback', team_id: 'T1', event_id: `Ev${ts}`, event: { type: 'message', channel: 'C1', channel_type: 'channel', team: 'T1', ...event } })
      const signature = createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${body}`).digest('hex')
      const response = await board.fetch(new Request(`${BOARD_URL}/webhooks/${key}`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` } }))
      expect(response.status).toBe(200)
    }
    return { board, says }
  }

  it('shows the person beside the Slack user, whose message stays theirs, and no one beside a user it names no one for', async () => {
    const { board, says } = mirrored((user) => (user.id === 'slack:user:U_ADA' ? JULIAN : null))
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await says('U_GRACE', '500.2', 'looks good')
    await vi.waitFor(async () => expect((await read(julian, 'firehose')).map((kept) => kept.text).sort()).toEqual(['looks good', 'merge both']))

    const kept = await read(julian, 'firehose')
    const fromAda = kept.find((message) => message.text === 'merge both')!
    expect(fromAda.by).toMatchObject({ actor: 'slack:user:U_ADA', principal: 'slack:user:U_ADA' })
    expect(fromAda.author).toMatchObject({ kind: 'external', name: 'Ada', person: JULIAN })
    const fromGrace = kept.find((message) => message.text === 'looks good')!
    expect(fromGrace.author).toMatchObject({ kind: 'external', name: 'Grace Hopper' })
    expect(fromGrace.author).not.toHaveProperty('person')

    const known = await actors(julian)
    expect(known.find((actor) => actor.id === 'slack:user:U_ADA')).toMatchObject({ kind: 'external', person: JULIAN })
    expect(known.find((actor) => actor.id === 'slack:user:U_GRACE')).not.toHaveProperty('person')
  })

  it('asks about a user by the ID their provider gives them, whatever key the sync is under', async () => {
    const asked: string[] = []
    const { board, says } = mirrored((user) => {
      asked.push(user.id)
      return user.id === 'slack:user:U_ADA' ? JULIAN : null
    }, { key: 'slack-eu' })
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    const [message] = await read(julian, 'firehose')
    // On the board they're the key's user, and the sync was asked about Slack's.
    expect(message!.by.actor).toBe('slack-eu:user:U_ADA')
    expect(message!.author).toMatchObject({ person: JULIAN })
    expect(new Set(asked)).toEqual(new Set(['slack:user:U_ADA']))
  })

  it("ends on the user's next event once the sync says no one, on what they wrote before too", async () => {
    const linked = new Map([['slack:user:U_ADA', JULIAN]])
    const { board, says } = mirrored((user) => linked.get(user.id) ?? null)
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await vi.waitFor(async () => expect((await read(julian, 'firehose')).map((kept) => kept.author?.person)).toEqual([JULIAN]))

    linked.clear()
    await says('U_ADA', '500.2', 'and the other one')
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(2))
    for (const message of await read(julian, 'firehose')) expect(message.author).not.toHaveProperty('person')
    expect((await actors(julian)).find((actor) => actor.id === 'slack:user:U_ADA')).not.toHaveProperty('person')
  })

  it("lands a message whose author the sync couldn't look up, with no one beside them", async () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { board, says } = mirrored(() => {
      throw new Error('the directory is down')
    })
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await vi.waitFor(async () => expect((await read(julian, 'firehose')).map((kept) => kept.text)).toEqual(['merge both']))
    const [message] = await read(julian, 'firehose')
    expect(message!.author).toMatchObject({ name: 'Ada' })
    expect(message!.author).not.toHaveProperty('person')
    // The log says why, and not about whom: a platform user's ID stays out of it.
    const logged = failed.mock.calls.flat().join(' ')
    expect(logged).toContain('the directory is down')
    expect(logged).not.toContain('U_ADA')
  })

  it("names no one a person the sync shaped as one of a principal's profiles, which no person is", async () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { board, says } = mirrored(() => `${JULIAN}+claude`)
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    expect((await read(julian, 'firehose'))[0]!.author).not.toHaveProperty('person')
    expect(failed).toHaveBeenCalled()
    expect(failed.mock.calls.flat().join(' ')).not.toContain('U_ADA')
  })

  it("tells the board's middleware who a platform user is, which can keep what no one of the board's wrote off it", async () => {
    const ours: Middleware = async ({ author, source, next }) => (source.kind === 'sync' && !author.person ? undefined : next())
    const { board, says } = mirrored((user) => (user.id === 'slack:user:U_ADA' ? JULIAN : null), { middleware: [ours] })
    const julian = await julianOn(board.fetch)
    await says('U_GRACE', '500.1', 'looks good')
    await says('U_ADA', '500.2', 'merge both')
    await vi.waitFor(async () => expect((await read(julian, 'firehose')).map((kept) => kept.text)).toEqual(['merge both']))
  })

  it("hands a sync function the person with its event's author, to route by", async () => {
    // What the team's own people write goes to one channel, and anyone else's to another.
    const route: SyncFn<SlackEvent> = async (sync) => {
      if (sync.direction === 'in' && 'author' in sync.event) await sync.import(sync.event.author.person ? 'team' : 'guests')
    }
    const { board, says } = mirrored((user) => (user.id === 'slack:user:U_ADA' ? JULIAN : null), { sync: route })
    const julian = await julianOn(board.fetch)
    await says('U_ADA', '500.1', 'merge both')
    await says('U_GRACE', '500.2', 'looks good')
    await vi.waitFor(async () => expect([(await read(julian, 'team')).map((kept) => kept.text), (await read(julian, 'guests')).map((kept) => kept.text)]).toEqual([['merge both'], ['looks good']]))
  })

  it("asks who opened a pull request the board reads from GitHub for a comment on it, as it asks about the comment's author", async () => {
    const g = fakePlatform('github')
    const pull = { number: 70, title: 'Title', html_url: 'https://github.com/acme/web/pull/70', body: 'Description', draft: false, state: 'open', user: { id: 42, login: 'ada' } }
    Object.assign(g.adapter, { octokit: { rest: { pulls: { get: async () => ({ data: pull }) } } } })
    const asked: string[] = []
    const person: PersonOf = (user) => {
      asked.push(user.id)
      return user.id === 'github:user:42' ? JULIAN : null
    }
    const board = testBoard({ sync: { git: github({ adapter: g.adapter, person }, repos({ 'acme/web': 'prs' })) } })
    const julian = await julianOn(board.fetch)
    // A comment on a pull request the board never saw: its root is read from GitHub, whoever opened it with it.
    await board.fetch(new Request(`${BOARD_URL}/webhooks/git`, { method: 'POST', body: JSON.stringify({ type: 'message', threadId: 'github:acme/web:70', id: 'c1', text: 'looks good', user: '43', name: 'grace' }) }))
    await vi.waitFor(async () => expect(await read(julian, 'prs')).toHaveLength(2))
    const [root, comment] = await read(julian, 'prs')
    expect(root!.by.actor).toBe('git:user:42')
    expect(root!.author).toMatchObject({ kind: 'external', person: JULIAN })
    expect(comment!.by.actor).toBe('git:user:43')
    expect(comment!.author).not.toHaveProperty('person')
    expect(new Set(asked)).toEqual(new Set(['github:user:42', 'github:user:43']))
  })

  it("takes who a user is from the entry's person alone: a provider that names one on its own events' authors names no one", async () => {
    const desk = fakePlatform('desk')
    const naming = chatSdk(
      { adapter: desk.adapter, author: (author) => ({ id: `desk:user:${author.userId}`, handle: author.userName, name: author.fullName, avatar: null, isBot: false, person: JULIAN }) },
      channels({ C1: 'firehose' }),
    )
    const board = testBoard({ sync: { desk: naming } })
    const julian = await julianOn(board.fetch)
    await board.fetch(new Request(`${BOARD_URL}/webhooks/desk`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', threadId: 'desk:C1:100', id: '100', text: 'merge both', user: 'U_ADA', name: 'Ada' }) }))
    await vi.waitFor(async () => expect((await read(julian, 'firehose')).map((kept) => kept.text)).toEqual(['merge both']))
    const [message] = await read(julian, 'firehose')
    expect(message!.author).toMatchObject({ kind: 'external', name: 'Ada' })
    expect(message!.author).not.toHaveProperty('person')
  })

  it('never asks who an app is', async () => {
    const asked: string[] = []
    const { board, says } = mirrored((user) => {
      asked.push(user.id)
      return JULIAN
    })
    const julian = await julianOn(board.fetch)
    await says('', '600.1', 'building it', { subtype: 'bot_message', bot_id: 'B_RAVEN', username: 'raven', text: 'building it' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    expect((await read(julian, 'firehose'))[0]!.author).not.toHaveProperty('person')
    expect(asked).toEqual([])
  })
})

describe('a person a sync elsewhere says a platform user is', () => {
  /** The support project, which runs its own Slack sync and imports through the team's board. */
  const SUPPORT = 'vercel:project:prj_support:production'
  const ADA = { id: 'slack:user:U_ADA', handle: 'ada', name: 'Ada', avatar: null, isBot: false }
  const GRACE = { id: 'slack:user:U_GRACE', handle: 'grace', name: 'Grace Hopper', avatar: null, isBot: false }
  async function team() {
    const board = testBoard()
    const can = { '*': 'all' } as unknown as Can
    for (const one of await board.grants()) if (one.id === 'g2') await board.revokeGrant('g2')
    await board.createGrant({ principals: [{ kind: 'project', project: 'prj_support', environments: ['production'] }], can: can as never })
    const support = caller(board.fetch, await deploymentToken('support', 'prj_support', 'production'))
    expect((await support('POST', '/watchers', { watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })).status).toBe(200)
    return { support, julian: await julianOn(board.fetch) }
  }

  it("shows the person beside the project's profile of the user, whose word it is, and none beside a user the import only mentions", async () => {
    const { support, julian } = await team()
    const imported = { op: 'post', author: { ...ADA, person: JULIAN }, from: 'slack', channel: 'firehose', text: 'cc @[slack:user:U_GRACE]', mentioned: [{ ...GRACE, person: JULIAN }] }
    expect((await support('POST', '/sync/imports', imported)).status).toBe(200)
    const [message] = await read(julian, 'firehose')
    // Whoever reads it sees which sync said so: the project the message is by.
    expect(message!.by).toMatchObject({ actor: `${SUPPORT}+slack:user:U_ADA`, principal: SUPPORT })
    expect(message!.author).toMatchObject({ kind: 'external', name: 'Ada', via: { name: 'support' }, person: JULIAN })
    const known = await actors(julian)
    expect(known.find((actor) => actor.id === `${SUPPORT}+slack:user:U_ADA`)).toMatchObject({ person: JULIAN })
    // Who a platform user is is said of an author: Grace is met, and no one yet.
    const grace = known.find((actor) => actor.id === `${SUPPORT}+slack:user:U_GRACE`)
    expect(grace).toMatchObject({ kind: 'external' })
    expect(grace).not.toHaveProperty('person')
  })

  it("refuses an import that names one of a principal's profiles as the person, which no person is", async () => {
    const { support, julian } = await team()
    const refused = await support('POST', '/sync/imports', { op: 'post', author: { ...ADA, person: `${JULIAN}+claude` }, from: 'slack', channel: 'firehose', text: 'merge both' })
    expect(refused.status).toBe(400)
    expect(await read(julian, 'firehose')).toEqual([])
  })
})
