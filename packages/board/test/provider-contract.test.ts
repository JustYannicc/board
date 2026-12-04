import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ChatSyncProvider, type ChatInput } from '../src/sync/chat-provider.ts'
import { chatSdk } from '../src/sync/chat-sdk.ts'
import { SyncProvider, type ProviderPost, type Receive, type ResolvedTarget, type SyncContext } from '../src/sync/provider.ts'
import { channels, mirror, type SyncIn } from '../src/sync/fn.ts'
import { envelope, eventSchema, type SyncResult } from '../src/sync/events.ts'
import { fakePlatform } from './sync-fixtures.ts'
import { BOARD_URL, caller, personToken, syncThread, testBoard } from './harness.ts'
import { oidcTokens, type CallerRequest, type HostPrincipal } from '../src/access/index.ts'
import { testAuth } from './tokens.ts'

/** A host's own verifier, which names the people its tokens are. */
const hostVerifier = (people: Record<string, HostPrincipal>) => (request: CallerRequest) =>
  people[request.credential ?? ''] ?? Response.json({ error: { code: 'unauthorized', message: 'who are you?' } }, { status: 401 })

const channel = 'https://provider.test/team:inbox'
const thread = `${channel}:conversation:1`
const Schema = eventSchema('opaque', 'message')
type Event = z.infer<typeof Schema>
type Input = { id: string; kind: 'message'; text: string } | { id: string; kind: 'reaction'; added: boolean }
type Post = { target: string; kind: ResolvedTarget['kind']; body: ProviderPost }
type Options = { starts?: boolean; failCallback?: boolean; failDelivery?: boolean }

const resolve = (target: string): ResolvedTarget => ({
  target: target === 'inbox' ? channel : target, channel,
  kind: target === 'inbox' || target === channel ? 'channel' : 'thread',
})
const author = { id: 'opaque:tenant:sample:user:42', handle: 'ada', name: 'Ada', avatar: null, isBot: false }

type Inbound = (sync: SyncIn<Event>) => unknown
/** `run` for what comes in, and a mirror of `tickets` for what goes out, on the channel named `inbox`. */
const routed = (run: Inbound, inbox = 'inbox') => channels<Event>({ [inbox]: (sync) => (sync.direction === 'in' ? run(sync) : mirror('tickets')(sync)) })

class NativeProvider extends SyncProvider<Event> {
  posts: Post[] = []
  attempts = 0
  private readonly failDelivery: boolean

  constructor(run: Inbound, options: Options) {
    super({ platform: 'opaque', canStartThreads: options.starts ?? true }, routed(run))
    this.failDelivery = options.failDelivery ?? false
  }

  override async receive(key: string, request: Request, emit: Receive) {
    if (request.headers.get('x-native-signature') !== 'valid') return new Response('invalid signature', { status: 401 })
    const input = await request.json() as Input
    const location = { channel: `${key}:${channel}`, thread: `${key}:${thread}`, subthread: null }
    await emit({ dedupe: input.id, raw: input, event: input.kind === 'message'
      ? { kind: 'message', ...location, message: input.id, text: input.text, isRoot: true, context: null, author }
      : { kind: 'reaction', ...location, message: 'root', emoji: 'eyes', added: input.added, author },
    })
    return new Response('ok')
  }

  override async resolveChannel() { return channel }
  override async resolveTarget(target: string) { return resolve(target) }
  override async post(target: string, kind: ResolvedTarget['kind'], body: ProviderPost) {
    if (++this.attempts === 1 && this.failDelivery) throw new Error('temporary delivery failure')
    this.posts.push({ target, kind, body })
    return { thread: kind === 'channel' ? `${target}:conversation:${this.posts.length}` : target, message: `sent:${this.posts.length}` }
  }
  override event(context: SyncContext) {
    return Schema.parse(envelope(this.platform, context.key, context.event, context.raw, context.id))
  }
}

class OpaqueChatProvider extends ChatSyncProvider<Event> {
  constructor(adapter: ReturnType<typeof fakePlatform>['adapter'], run: Inbound, options: Options) {
    super({
      platform: 'opaque', adapter, canStartThreads: options.starts ?? true,
      author: () => author, resolveChannel: async () => channel,
      resolveTarget: async (target) => resolve(target), channelOf: () => channel,
    }, routed(run))
  }

  override eventId(key: string, input: ChatInput) {
    const raw = input.kind === 'reaction' ? input.reaction.raw : input.kind === 'deleted' ? input.raw : input.message.raw
    return z.object({ delivery_id: z.string() }).parse(raw).delivery_id
  }
  override event(context: SyncContext) {
    return Schema.parse(envelope(this.platform, context.key, context.event, context.raw, context.id))
  }
}

function nativeFixture(run: Inbound, options: Options) {
  const provider = new NativeProvider(run, options)
  return { provider, posts: provider.posts, payload: (input: Input) => input, attempts: () => provider.attempts, author: author.id }
}

function chatFixture(run: Inbound, options: Options) {
  const fake = recording(fakePlatform('opaque'), options)
  return { ...fake, provider: new OpaqueChatProvider(fake.adapter, run, options), author: author.id }
}

/** `chatSdk()` with no hooks, on an adapter that knows its own IDs, as a real one does. */
function chatSdkFixture(run: Inbound, options: Options) {
  const fake = recording(fakePlatform('opaque', (adapter) => {
    adapter.channelIdFromThreadId = (id) => id.replace(/:conversation:\d+$/, '')
  }), options)
  // Its channels hold many threads, as Slack's do, so it opts in to starting them.
  const provider = chatSdk({ adapter: fake.adapter, platform: 'opaque', canStartThreads: options.starts ?? true }, routed(run, channel))
  return { ...fake, provider, author: 'opaque:user:42' }
}

/** A fake platform that checks signatures, and records each post and delivery attempt. */
function recording(fake: ReturnType<typeof fakePlatform>, options: Options) {
  const posts: Post[] = []
  let attempts = 0
  const post = fake.adapter.postMessage.bind(fake.adapter)
  fake.adapter.postMessage = async (id, body) => {
    if (++attempts === 1 && options.failDelivery) throw new Error('temporary delivery failure')
    posts.push({ target: id.slice('opaque:'.length), kind: 'thread', body: body as ProviderPost })
    return post(id, body)
  }
  const channelPost = fake.adapter.postChannelMessage!.bind(fake.adapter)
  fake.adapter.postChannelMessage = async (id, body) => {
    posts.push({ target: id.slice('opaque:'.length), kind: 'channel', body: body as ProviderPost })
    return channelPost(id, body)
  }
  const receive = fake.adapter.handleWebhook.bind(fake.adapter)
  fake.adapter.handleWebhook = (request, options) => request.headers.get('x-native-signature') === 'valid'
    ? receive(request, options) : Promise.resolve(new Response('invalid signature', { status: 401 }))
  const payload = (input: Input) => input.kind === 'message'
    ? { type: 'message', threadId: `opaque:${thread}`, id: input.id, text: input.text, user: '42', raw: { delivery_id: input.id } }
    : { type: 'reaction', threadId: `opaque:${thread}`, messageId: 'root', emoji: 'eyes', added: input.added, user: '42', raw: { delivery_id: input.id } }
  return { adapter: fake.adapter, posts, payload, attempts: () => attempts }
}

function providerContract(name: string, fixture: typeof nativeFixture | typeof chatFixture | typeof chatSdkFixture) {
  describe(`provider contract: ${name}`, () => {
    async function setup(options: Options = {}) {
      const events: Event[] = []
      const results: SyncResult[] = []
      const run: Inbound = async (sync) => {
        events.push(sync.event)
        const result = await sync.import('tickets')
        results.push(result)
        if (options.failCallback) {
          await sync.board.reply(result.root!, 'ack')
          if (events.length === 1) throw new Error('interrupted after import')
        }
      }
      const configured = fixture(run, options)
      const board = testBoard({ sync: { tickets: configured.provider } })
      const call = caller(board.fetch, await personToken())
      const send = (input: Input, signed = true) => board.fetch(new Request(`${BOARD_URL}/webhooks/tickets`, {
        method: 'POST', headers: signed ? { 'x-native-signature': 'valid' } : {}, body: JSON.stringify(configured.payload(input)),
      }))
      const read = async () => (await call('GET', '/messages?channel=tickets')).body.messages as { id: number; text: string; reactions: Record<string, string[]> }[]
      return { ...configured, board, call, send, read, events, results }
    }

    it('authenticates before admitting an event', async () => {
      const test = await setup()
      expect((await test.send({ id: 'root', kind: 'message', text: 'forged' }, false)).status).toBe(401)
      expect(test.events).toEqual([])
      expect(await test.read()).toEqual([])
      expect((await test.send({ id: 'root', kind: 'message', text: 'signed' })).status).toBe(200)
      await vi.waitFor(async () => expect((await test.read()).map((message) => message.text)).toEqual(['signed']))
    })

    it('deduplicates native deliveries and exposes durable callback IDs', async () => {
      const test = await setup()
      const root: Input = { id: 'root', kind: 'message', text: 'hello' }
      await test.send(root)
      await test.send(root)
      const reaction: Input = { id: 'r1', kind: 'reaction', added: true }
      await test.send(reaction)
      await test.send(reaction)
      await vi.waitFor(() => expect(test.events).toHaveLength(2))
      const history = await test.board.servers[1]!.session(`inbox:tickets:${channel}`).history()
      expect(history.map((event) => event.id)).toEqual(test.events.map((event) => event.id))
      expect(Object.isFrozen(test.events[0])).toBe(true)
    })

    it('isolates concurrent webhook contexts when a provider is used by two entries', async () => {
      const events: Event[] = []
      const configured = fixture(async (sync) => {
        events.push(sync.event)
        await sync.import('tickets')
      }, { starts: false })
      const board = testBoard({ sync: { left: configured.provider, right: configured.provider } })
      await Promise.all(['left', 'right'].map((key) => board.fetch(new Request(`${BOARD_URL}/webhooks/${key}`, {
        method: 'POST', headers: { 'x-native-signature': 'valid' },
        body: JSON.stringify(configured.payload({ id: key, kind: 'message', text: key })),
      }))))
      await vi.waitFor(() => expect(events).toHaveLength(2))
      for (const event of events) {
        expect(event.thread).toBe(`${event.key}:${thread}`)
        if (event.kind === 'message') expect(event.text).toBe(event.key)
      }
      expect(new Set(events.map((event) => event.id)).size).toBe(2)
    })

    it("lets the platform's retry through when the board couldn't store the first delivery", async () => {
      const configured = fixture(async () => {}, {})
      const stored: string[] = []
      let attempts = 0
      const emit = async (received: { dedupe: string }) => {
        if (++attempts === 1) throw new Error('the board is down')
        stored.push(received.dedupe)
      }
      const delivery = () => new Request(`${BOARD_URL}/webhooks/tickets`, {
        method: 'POST', headers: { 'x-native-signature': 'valid' }, body: JSON.stringify(configured.payload({ id: 'root', kind: 'message', text: 'hello' })),
      })
      await expect(configured.provider.receive('tickets', delivery(), emit as never)).rejects.toThrow('the board is down')
      expect((await configured.provider.receive('tickets', delivery(), emit as never)).status).toBe(200)
      expect(stored).toHaveLength(1)
    })

    it('keeps distinct add/remove/add occurrences even when the final payload repeats', async () => {
      const test = await setup()
      await test.send({ id: 'root', kind: 'message', text: 'hello' })
      await test.send({ id: 'r1', kind: 'reaction', added: true })
      await test.send({ id: 'r2', kind: 'reaction', added: false })
      await test.send({ id: 'r3', kind: 'reaction', added: true })
      await test.send({ id: 'r3', kind: 'reaction', added: true })
      await vi.waitFor(() => expect(test.events.map((event) => event.type)).toEqual(['message', 'reaction.added', 'reaction.removed', 'reaction.added']))
      // The provider names its user on its platform; the board, under the key it came through.
      expect((await test.read())[0]?.reactions).toEqual({ eyes: [test.author.replace(/^opaque:/, 'tickets:')] })
      expect(new Set(test.events.map((event) => event.id)).size).toBe(4)
    })

    it('resumes a callback after import with stable results and writes', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const test = await setup({ failCallback: true })
        await test.send({ id: 'root', kind: 'message', text: 'hello' })
        await vi.waitFor(() => expect(error).toHaveBeenCalled())
        await vi.waitFor(async () => {
          await test.board.skipHold(test.board.servers[1]!, `inbox:tickets:${channel}`)
          await test.board.servers[1]!.drain(`inbox:tickets:${channel}`)
          expect(test.results).toHaveLength(2)
          // Each pass waits for claims to clear first, so give it time under load.
        }, { timeout: 5_000 })
        expect(test.results[1]).toEqual(test.results[0])
        expect(test.events[1]?.id).toBe(test.events[0]?.id)
        expect((await test.read()).map((message) => message.text)).toEqual(['hello', 'ack'])
        await vi.waitFor(() => expect(test.posts).toHaveLength(1))
      } finally { error.mockRestore() }
    })

    it('routes opaque destinations and records delivery receipts after retry', async () => {
      const test = await setup({ failDelivery: true })
      await test.send({ id: 'root', kind: 'message', text: 'hello' })
      await vi.waitFor(() => expect(test.results).toHaveLength(1))
      const reply = await test.call('POST', '/messages', { re: test.results[0]!.root, text: 'outgoing' })
      await vi.waitFor(() => expect(test.attempts()).toBe(1))
      await vi.waitFor(async () => {
        await test.board.skipHold(test.board.servers[0]!, 'board')
        await test.board.servers[0]!.drain('board')
        expect(test.posts).toHaveLength(1)
      })
      expect(test.posts[0]).toMatchObject({ target: thread, kind: 'thread' })
      await vi.waitFor(async () => {
        const history = await test.board.servers[0]!.session('board').history()
        expect(history.filter((event) => event.type === 'message.synced' && String(event.payload.id) === reply.body.message.id)).toHaveLength(1)
      })
    })

    it('starts threads through static reverse routing', async () => {
      const test = await setup()
      await test.call('POST', '/messages', { channel: 'tickets', text: 'board root' })
      await vi.waitFor(() => expect(test.posts).toHaveLength(1))
      expect(test.posts[0]).toMatchObject({ target: channel, kind: 'channel' })
    })

    it("starts no thread where it can't, and still delivers to one the board thread is synced with", async () => {
      const test = await setup({ starts: false })
      const root = await test.call('POST', '/messages', { channel: 'tickets', text: 'board root' })
      expect((await syncThread(test.call, root.body.message.id, `tickets:${thread}`)).status).toBe(200)
      await test.call('POST', '/messages', { re: root.body.message.id, text: 'reply after it synced' })
      // The reply is all that went out: the root, which had its turn before it, started nothing.
      await vi.waitFor(() => expect(test.posts).toHaveLength(1))
      expect(test.posts[0]).toMatchObject({ target: thread, kind: 'thread' })
    })

    it('keeps files visible when uploads are unsupported', async () => {
      const test = await setup()
      await test.send({ id: 'root', kind: 'message', text: 'hello' })
      await vi.waitFor(() => expect(test.results).toHaveLength(1))
      const uploaded = await test.board.fetch(new Request(`${BOARD_URL}/attachments`, {
        method: 'POST', headers: { authorization: `Bearer ${await personToken()}`, 'content-type': 'image/png', 'x-board-filename': 'proof.png' }, body: new Uint8Array([1, 2, 3]),
      }))
      const attachment = (await uploaded.json()).attachment
      await test.call('POST', '/messages', { re: test.results[0]!.root, text: 'proof', attachments: [attachment.id] })
      await vi.waitFor(() => expect(test.posts).toHaveLength(1))
      expect(test.posts[0]?.body.markdown).toContain('proof.png')
      expect(test.posts[0]?.body.files).toBeUndefined()
    })
  })
}

providerContract('native', nativeFixture)
providerContract('Chat SDK bridge', chatFixture)
providerContract('chatSdk() with no hooks', chatSdkFixture)

describe('who a post is from', () => {
  it("gives a platform a sender for every author a credential named: a host's person by the handle it named, a Vercel login's by its user ID, and their agents", async () => {
    const posted = async (verified: boolean) => {
      const provider = new NativeProvider(async (sync) => { await sync.import('tickets') }, {})
      const board = testBoard({ sync: { tickets: provider }, ...(verified ? { authenticate: hostVerifier({ pt_julian: { id: 'vercel:user:u_julian', kind: 'person', handle: 'julian' } }) } : {}) })
      const token = verified ? 'pt_julian' : await personToken()
      const writers = [
        // A handle and a name the client sends change nothing.
        caller(board.fetch, token, { 'x-board-handle': 'ceo', 'x-board-name': encodeURIComponent('The CEO') }),
        caller(board.fetch, token, { 'x-board-profile': 'clever-lemur;avatar="https://example.com/lemur.png"' }),
      ]
      // What the board's view of each author says as it posts: sync reads the same from `/actors`.
      const authors: boolean[] = []
      for (const [i, writer] of writers.entries()) {
        const { message } = (await writer('POST', '/messages', { channel: 'tickets', text: `post ${i}` })).body as { message: { author: { verified?: true } } }
        authors.push(message.author.verified ?? false)
        await vi.waitFor(() => expect(provider.posts).toHaveLength(i + 1))
      }
      expect(authors).toEqual([true, true])
      return provider.posts.map((post) => [post.body.as, post.body.markdown])
    }
    expect(await posted(true)).toEqual([
      [{ name: 'julian', avatar: 'https://vercel.com/api/www/avatar?u=julian&s=64&format=png', attribution: '' }, '**julian**: post 0'],
      [{ name: 'clever-lemur via julian', avatar: 'https://example.com/lemur.png', attribution: ' via julian' }, '**clever-lemur via julian**: post 1'],
    ])
    // A Vercel login says only who a person is, so they go by their user ID, and no picture is guessed from it.
    expect(await posted(false)).toEqual([
      [{ name: 'u_julian', avatar: null, attribution: '' }, '**u_julian**: post 0'],
      [{ name: 'clever-lemur via u_julian', avatar: 'https://example.com/lemur.png', attribution: ' via u_julian' }, '**clever-lemur via u_julian**: post 1'],
    ])
  })

  it("gives each write the sender its own credential named: the same person by a host's handle, then by their Vercel login", async () => {
    const provider = new NativeProvider(async (sync) => { await sync.import('tickets') }, {})
    // A host that also takes Vercel logins: the same person through either.
    const host = hostVerifier({ pt_julian: { id: 'vercel:user:u_julian', kind: 'person', handle: 'julian' } })
    const tokens = oidcTokens(testAuth)
    const board = testBoard({ sync: { tickets: provider }, authenticate: (request) => (request.credential === 'pt_julian' ? host(request) : tokens(request)) })
    await caller(board.fetch, 'pt_julian')('POST', '/messages', { channel: 'tickets', text: 'as the host named me' })
    await vi.waitFor(() => expect(provider.posts).toHaveLength(1))
    await caller(board.fetch, await personToken('u_julian'), { 'x-board-handle': 'ceo' })('POST', '/messages', { channel: 'tickets', text: 'as my login names me' })
    await vi.waitFor(() => expect(provider.posts).toHaveLength(2))
    expect(provider.posts.map((post) => [post.body.as?.name ?? null, post.body.markdown])).toEqual([
      ['julian', '**julian**: as the host named me'],
      ['u_julian', '**u_julian**: as my login names me'],
    ])
  })

  it("gives an agent with no avatar, or the board's built-in mark, its person's Vercel avatar", async () => {
    const provider = new NativeProvider(async (sync) => { await sync.import('tickets') }, {})
    const people = { pt_julian: { id: 'vercel:user:u_julian', kind: 'person', handle: 'julian' }, pt_ada: { id: 'vercel:user:u_ada', kind: 'person', handle: 'user-u_ada' } } as const
    const board = testBoard({ sync: { tickets: provider }, authenticate: hostVerifier(people) })
    const claude = caller(board.fetch, 'pt_julian', { 'x-board-profile': 'claude;avatar="https://board.test/api/board/avatars/claude"' })
    // No username to go by: the handle the board made up isn't one.
    const unnamed = caller(board.fetch, 'pt_ada', { 'x-board-profile': 'claude' })
    await claude('POST', '/messages', { channel: 'tickets', text: 'from claude' })
    await vi.waitFor(() => expect(provider.posts).toHaveLength(1))
    await unnamed('POST', '/messages', { channel: 'tickets', text: 'from another claude' })
    await vi.waitFor(() => expect(provider.posts).toHaveLength(2))
    expect(provider.posts[0]!.body.as).toEqual({ name: 'claude via julian', avatar: 'https://vercel.com/api/www/avatar?u=julian&s=64&format=png', attribution: ' via julian' })
    expect(provider.posts[1]!.body.as?.avatar).toBeNull()
  })
})
