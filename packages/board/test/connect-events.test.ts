import { generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { vercel } from '../src/backend-vercel/index.default.ts'
import { board as createBoard } from '../src/server/index.ts'
import type { Middleware } from '../src/server/middleware.ts'
import { connector, ConnectProvider, type ConnectEvent, type ConnectOptions } from '../src/sync/connect.ts'
import { into, type SyncFn } from '../src/sync/fn.ts'
import { BOARD_URL, caller, personToken, PROJECT_ID, TEAM_ID, testBoard, testKeys, triggerToken, VERCEL_ISS } from './harness.ts'
import { as, fakeMessageboard } from './messageboard.ts'

// Vercel's issuer, as the network serves it: its discovery document and its keys. Nothing else is reachable.
const DISCOVERY = `${VERCEL_ISS}/.well-known/openid-configuration`
const KEYS = `${VERCEL_ISS}/.well-known/jwks`
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === DISCOVERY) return Response.json({ issuer: VERCEL_ISS, jwks_uri: KEYS })
    if (url === KEYS) return Response.json(testKeys)
    return new Response('not found', { status: 404 })
  })
  // The deployment the board runs in: Connect forwards to one project and environment.
  vi.stubEnv('VERCEL_PROJECT_ID', PROJECT_ID)
  vi.stubEnv('VERCEL_ENV', 'production')
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

type Message = { id: string; text: string; re: string | null; by: { actor: string }; author: { name: string; handle: string } | null; attachments: { id: string; name: string; type: string }[]; blocks: unknown[] }

async function setup(sync: SyncFn<ConnectEvent> = into('issues'), name = 'jira/acme', key = 'jira', options: ConnectOptions = {}, middleware: Middleware[] = []) {
  const board = testBoard({ sync: { [key]: connector(name, sync, options) }, middleware })
  const token = await personToken()
  const call = caller(board.fetch, token)
  /** A trigger as Connect forwards it: the service's body, Connect's token, and what it names the event. */
  const forward = async (body: string, options: { token?: string | null; id?: string; type?: string; contentType?: string } = {}) => {
    const sent = options.token === undefined ? await triggerToken(name) : options.token
    return board.fetch(new Request(`${BOARD_URL}/webhooks/${key}`, {
      method: 'POST', body,
      headers: {
        'content-type': options.contentType ?? 'application/json',
        ...(sent === null ? {} : { authorization: `Bearer ${sent}` }),
        ...(options.id ? { 'x-trigger-event-id': options.id } : {}),
        ...(options.type ? { 'x-trigger-event-type': options.type } : {}),
      },
    }))
  }
  const read = async () => (await call('GET', '/messages?channel=issues')).body.messages as Message[]
  const file = async (id: string) => (await board.fetch(new Request(`${BOARD_URL}/attachments/${id}`, { headers: { authorization: `Bearer ${token}` } }))).text()
  return { board, forward, read, file }
}

const created = JSON.stringify({ webhookEvent: 'jira:issue_created', issue: { key: 'PROJ-12', fields: { summary: 'checkout is down' } } })

it("lands an event Connect forwards as a message by the connector, whose text is the event's type and nothing of its body", async () => {
  const { forward, read } = await setup()
  expect((await forward(created, { id: 'evt_1', type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect(await read()).toHaveLength(1))
  const [message] = await read()
  expect([message!.text, message!.re, message!.author?.name, message!.author?.handle]).toEqual(['jira:issue_created', null, 'jira/acme', 'acme'])
  expect([message!.attachments, message!.blocks]).toEqual([[], []])
})

it("lands what a function of your own writes from the event's body", async () => {
  const { forward, read } = await setup(async (sync) => {
    if (sync.direction !== 'in' || sync.event.name !== 'jira:issue_created') return
    const { issue } = JSON.parse(sync.event.raw!.body) as { issue: { key: string; fields: { summary: string } } }
    await sync.import('issues', { text: `${issue.key} ${issue.fields.summary}` })
  })
  expect((await forward(created, { id: 'evt_1', type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect(await read()).toHaveLength(1))
  const [message] = await read()
  expect([message!.text, message!.author?.name]).toEqual(['PROJ-12 checkout is down', 'jira/acme'])
})

it('refuses a request Connect did not forward for this connector, this project, and this environment', async () => {
  const { forward, read } = await setup()
  // Everything a forwarded trigger's token says, under the key ID Vercel's keys go by, signed with a key that isn't one of them.
  const { privateKey } = await generateKeyPair('RS256')
  const forged = await new SignJWT({ project_id: PROJECT_ID, owner_id: TEAM_ID, environment: 'production', trigger: { uid: 'jira/acme', service: 'jira' } })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(VERCEL_ISS).setIssuedAt().setExpirationTime('1h').sign(privateKey)
  const refused: Record<string, string | null> = {
    'no token': null,
    'a token no key of Vercel signed': forged,
    "another project's": await triggerToken('jira/acme', { project_id: 'prj_other' }),
    "another environment's": await triggerToken('jira/acme', { environment: 'preview' }),
    "another connector's": await triggerToken('jira/other'),
    "the project's own token, which names no trigger": await triggerToken('jira/acme', { trigger: undefined }),
  }
  for (const [why, token] of Object.entries(refused))
    expect([why, (await forward(created, { token, id: `evt_${why}`, type: 'jira:issue_created' })).status]).toEqual([why, 401])
  // One Connect did forward gets through, and it is the only message there.
  expect((await forward(created, { id: 'evt_real', type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect((await read()).map((message) => message.text)).toEqual(['jira:issue_created']))
})

it("takes an event its host vouches for, with no token of Connect's", async () => {
  // A host that gets Connect's events another way, and checked each before handing it over.
  class Hosted extends ConnectProvider {
    protected override async forwarded() {
      return { service: 'jira' }
    }
  }
  const board = testBoard({ sync: { jira: new Hosted('jira/acme', into('issues')) } })
  const call = caller(board.fetch, await personToken())
  const sent = await board.fetch(new Request(`${BOARD_URL}/webhooks/jira`, { method: 'POST', body: created, headers: { 'content-type': 'application/json', 'x-trigger-event-id': 'evt_1', 'x-trigger-event-type': 'jira:issue_created' } }))
  expect(sent.status).toBe(200)
  await vi.waitFor(async () => expect(((await call('GET', '/messages?channel=issues')).body.messages as Message[]).map((message) => [message.text, message.author?.name])).toEqual([['jira:issue_created', 'jira/acme']]))
})

it('takes a connector by the name its project knows it by', async () => {
  const { forward, read } = await setup()
  const token = await triggerToken('jira/acme', { trigger: { uid: 'jira/shared', projectUid: 'jira/acme', service: 'jira' } })
  expect((await forward(created, { token, id: 'evt_1', type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect(await read()).toHaveLength(1))
})

it('lands an event once, however often its service sends it, and each event as a thread of its own', async () => {
  const { forward, read } = await setup()
  for (const id of ['evt_1', 'evt_1', 'evt_2']) expect((await forward(created, { id, type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  // Give a third message the time to show up, were one coming.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect((await read()).map((message) => message.re)).toEqual([null, null])
})

it('keeps each event a thread of its own under the longest names, and refuses a connector name a board cannot hold', async () => {
  const { forward, read } = await setup(into('issues'), `jira/${'a'.repeat(123)}`, 'jira-issues-of-the-whole-company-and-everyone-in-it')
  // Two IDs that differ only at their end, each too long to sit whole beside the entry's and the connector's names.
  const id = 'evt_'.padEnd(127, '0')
  await forward(created, { id: `${id}1`, type: 'jira:issue_created' })
  await forward(created, { id: `${id}2`, type: 'jira:issue_updated' })
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  expect((await read()).map((message) => [message.text, message.re]).sort()).toEqual([['jira:issue_created', null], ['jira:issue_updated', null]])

  expect(() => connector(`jira/${'a'.repeat(124)}`, into('issues'))).toThrow(/up to 128 characters/)
})

it('keeps an event a middleware drops off the board, hands it to its function once, and tells nobody what the middleware said', async () => {
  const guard: Middleware = async ({ write, respond, next }) => (write.text === 'jira:issue_deleted' ? respond('Deleted issues stay off the board.') : next())
  const imported: [string, string | null][] = []
  const { forward, read } = await setup(async (sync) => {
    if (sync.direction !== 'in') return
    const { message } = await sync.import('issues')
    imported.push([sync.event.name, message === null ? null : 'landed'])
  }, 'jira/acme', 'jira', {}, [guard])
  expect((await forward('{}', { id: 'evt_1', type: 'jira:issue_deleted' })).status).toBe(200)
  expect((await forward(created, { id: 'evt_2', type: 'jira:issue_created' })).status).toBe(200)
  await vi.waitFor(async () => expect((await read()).map((message) => message.text)).toEqual(['jira:issue_created']))
  // The function is told nothing landed for the one that was dropped, and isn't handed it again: a connector has nobody to answer.
  await vi.waitFor(() => expect(imported).toEqual([['jira:issue_deleted', null], ['jira:issue_created', 'landed']]))
})

it("lands an event Connect couldn't name under its service's name, once for the same body", async () => {
  const bodies: string[] = []
  const { forward, read } = await setup(async (sync) => {
    if (sync.direction !== 'in') return
    bodies.push(sync.event.raw!.body)
    await sync.import('issues')
  })
  const updated = created.replace('issue_created', 'issue_updated')
  for (const body of [created, created, updated]) expect((await forward(body)).status).toBe(200)
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect((await read()).map((message) => message.text)).toEqual(['jira', 'jira'])
  expect(bodies.sort()).toEqual([created, updated].sort())
})

it('hands a sync function each event by its name, with its body as its service sent it, to route as it likes', async () => {
  const seen: { name: string; channel: string; contentType: string | undefined; body: string | undefined }[] = []
  const { forward, read } = await setup(async (sync) => {
    if (sync.direction !== 'in') return
    const { event } = sync
    seen.push({ name: event.name, channel: sync.channel, contentType: event.raw?.contentType, body: event.raw?.body })
    // Only what's created lands: the function decides, by the event's name.
    if (event.name === 'jira:issue_created') await sync.import('issues')
  })
  // JSON, a form as Twilio sends one, and an event with no body at all.
  const form = 'MessageSid=SM1&Body=hello+there'
  await forward(created, { id: 'evt_1', type: 'jira:issue_created' })
  await forward(form, { id: 'SM1', type: 'message.received', contentType: 'application/x-www-form-urlencoded; charset=utf-8' })
  await forward('', { id: 'evt_3', type: 'ping' })
  await vi.waitFor(() => expect(seen).toHaveLength(3))
  expect(seen.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: 'jira:issue_created', channel: 'jira/acme', contentType: 'application/json', body: created },
    { name: 'message.received', channel: 'jira/acme', contentType: 'application/x-www-form-urlencoded; charset=utf-8', body: form },
    { name: 'ping', channel: 'jira/acme', contentType: 'application/json', body: '' },
  ])
  await vi.waitFor(async () => expect((await read()).map((message) => message.text)).toEqual(['jira:issue_created']))
})

it('with raw, attaches the event to its message as its service sent it, under the text its function wrote or its type', async () => {
  const { forward, read, file } = await setup(async (sync) => {
    if (sync.direction !== 'in') return
    await sync.import('issues', sync.event.name === 'jira:issue_created' ? { text: 'PROJ-12 checkout is down' } : {})
  }, 'jira/acme', 'jira', { raw: true })
  const updated = created.replace('issue_created', 'issue_updated')
  await forward(created, { id: 'evt_1', type: 'jira:issue_created' })
  await forward(updated, { id: 'evt_2', type: 'jira:issue_updated' })
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  const messages = await read()
  expect(messages.map((message) => [message.text, message.attachments.map(({ name, type }) => [name, type])]).sort()).toEqual([
    ['PROJ-12 checkout is down', [['event.json', 'application/json']]],
    ['jira:issue_updated', [['event.json', 'application/json']]],
  ])
  // Each file is the body as it came, byte for byte.
  const sent = Object.fromEntries(await Promise.all(messages.map(async (message) => [message.text, await file(message.attachments[0]!.id)])))
  expect(sent).toEqual({ 'PROJ-12 checkout is down': created, 'jira:issue_updated': updated })
})

it('with raw, keeps a body that is not JSON in a text file of the type it was sent as, and attaches nothing for an event with no body', async () => {
  const { forward, read, file } = await setup(into('issues'), 'jira/acme', 'jira', { raw: true })
  const form = 'MessageSid=SM1&Body=hello+there'
  await forward(form, { id: 'SM1', type: 'message.received', contentType: 'application/x-www-form-urlencoded; charset=utf-8' })
  await forward('', { id: 'evt_2', type: 'ping' })
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  const messages = await read()
  const received = messages.find((message) => message.text === 'message.received')!
  expect(received.attachments.map(({ name, type }) => [name, type])).toEqual([['event.txt', 'application/x-www-form-urlencoded']])
  expect(await file(received.attachments[0]!.id)).toBe(form)
  // Nothing was sent, so nothing is attached, and no line says a file is missing.
  const ping = messages.find((message) => message.text.startsWith('ping'))!
  expect([ping.text, ping.attachments]).toEqual(['ping', []])
})

it("on Vercel's board, lands each event for every reader, and hands the function an event too big for the inbox by its name, without its body", async () => {
  // The deployment is the project Vercel's API knows it as.
  vi.stubEnv('VERCEL_PROJECT_ID', 'prj_pong')
  onTestFinished(() => void vi.stubEnv('VERCEL_PROJECT_ID', PROJECT_ID))
  const api = fakeMessageboard()
  const url = 'https://pong.example/api/board'
  const backend = (principal: string) => vercel({ team: 'team_test', api: 'http://localhost', fetch: as(api, principal), files: api.files })
  // A function of the project's own: it writes the issue's key where it got the body, and the event's type where it didn't.
  const route: SyncFn<ConnectEvent> = async (sync) => {
    if (sync.direction !== 'in' || sync.event.name !== 'jira:issue_created') return
    const body = sync.event.raw?.body
    await sync.import(sync.key === 'jira' ? 'issues' : 'events', body === undefined ? {} : { text: `${(JSON.parse(body) as { issue: { key: string } }).issue.key} created` })
  }
  // Two entries for the one connector: one lands what the function writes, the other attaches the event too.
  const pong = createBoard({ backend: backend('project:prj_pong:production'), url, basePath: '/api/board', sync: { jira: connector('jira/acme', route), whole: connector('jira/acme', route, { raw: true }) } })
  const forward = async (key: string, id: string, body: string) =>
    pong.fetch(new Request(`${url}/webhooks/${key}`, {
      method: 'POST', body,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await triggerToken('jira/acme', { project_id: 'prj_pong' })}`,
        'x-trigger-event-id': id, 'x-trigger-event-type': 'jira:issue_created',
      },
    }))
  // Vercel's API keeps an inbox event's delivery up to 256 KB.
  const sized = (key: string, bytes: number) => JSON.stringify({ webhookEvent: 'jira:issue_created', issue: { key, fields: { description: 'x'.repeat(bytes) } } })
  const [mid, big] = [sized('PROJ-13', 20 * 1024), sized('PROJ-14', 300 * 1024)]
  for (const key of ['jira', 'whole'])
    for (const [id, body] of [['evt_small', created], ['evt_mid', mid], ['evt_big', big]] as const) expect((await forward(key, id, body)).status).toBe(200)
  // A person's handle, which knows nothing of the deployment's providers.
  const julian = createBoard({ backend: backend('user:u_jb') })
  const read = async (channel: string) => (await julian.channel(channel).messages()).messages
  await vi.waitFor(async () => expect([(await read('issues')).length, (await read('events')).length]).toEqual([3, 3]))
  // Without raw, a message is what the function wrote, or the event's type where the inbox kept no body.
  expect((await read('issues')).map((message) => [message.text, message.from, (message.attachments ?? []).length]).sort()).toEqual([
    ['PROJ-12 created', 'pong/jira', 0], ['PROJ-13 created', 'pong/jira', 0], ['jira:issue_created', 'pong/jira', 0],
  ])
  // With raw, the event comes too, as it was sent.
  const events = await read('events')
  const landed = (start: string) => events.find((message) => message.text.startsWith(start))!
  for (const [start, body] of [['PROJ-12 created', created], ['PROJ-13 created', mid]] as const) {
    const [kept] = landed(start).attachments!
    expect([landed(start).text, kept!.name]).toEqual([start, 'event.json'])
    expect(await (await julian.download(kept!.id)).text()).toBe(body)
  }
  // The one the inbox couldn't keep lands without its file, and a line names the file that is missing.
  const lost = landed('jira:issue_created')
  expect([lost.text.split('\n')[0], lost.attachments ?? []]).toEqual(['jira:issue_created', []])
  expect(lost.text.split('\n').at(-1)).toContain('event.json')
})
