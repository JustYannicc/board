import { z } from 'zod'
import type { SourceMessage, SourceRead } from '../api/routes.ts'
import type { ExternalAuthor, ExternalEvent, ExternalFile } from '../contract/external.ts'
import { envelope, eventSchema, type SyncRoot } from './events.ts'
import type { SyncFn } from './fn.ts'
import { SyncProvider, UnreadableError, type PersonOf, type ProviderDelivery, type Receive, type ResolvedTarget, type SyncContext } from './provider.ts'
import { slug, tagOf } from './tags.ts'

const [messageEvent, , , , lifecycleEvent] = eventSchema('plain', 'message').options
/**
 * What Plain sends: a customer's message (`message.received`), the team's answer to them
 * (`message.sent`), an internal `note`, and a thread opening or changing its status, labels, or
 * priority. A message's `context` is how it was said: `email`, `chat`, `slack`, `discord`,
 * `ms_teams`, or `note`.
 */
export const PlainEvent = z.discriminatedUnion('kind', [
  messageEvent.extend({ type: z.enum(['message.received', 'message.sent', 'note']) }),
  lifecycleEvent.extend({ type: z.enum(['thread.created', 'thread.status_changed', 'thread.labels_changed', 'thread.priority_changed']) }),
])
export type PlainEvent = z.infer<typeof PlainEvent>

export type PlainOptions = {
  /** The workspace's request signing secret (**Settings > Request signing**): every webhook is checked against it. */
  secret: string
  /**
   * A machine user's API key, to read with: a thread's properties, who wrote in it, and its files.
   * The board writes nothing to Plain, so a key that only reads is enough.
   */
  apiKey: string
  /** The `username:password` in the webhook target's URL, when it has them: a request without them is refused. */
  basicAuth?: string
  /**
   * Which person on the board a Plain teammate or customer is: their actor ID
   * (`vercel:user:u_abc123`), or null for no one. It shows beside them as this sync's word
   * (`person` on their author view), and they stay the Plain user. The board asks about the author
   * of every event, so keep what you look up.
   */
  person?: PersonOf
}

/**
 * Brings Plain onto the board: each Plain thread is a board thread, its messages and notes are
 * replies, and its status, priority, tier, and labels are labels on the root. `sync` is what each
 * event does, like `into('cases')`. The board writes nothing to Plain: a sync function that wants
 * a note, a reply, or a status there calls Plain's API itself.
 */
export function plain(options: PlainOptions, sync: SyncFn<PlainEvent>): PlainProvider {
  return new PlainProvider(options, sync)
}

const API = 'https://core-api.uk.plain.com/graphql/v1'
/** How old a delivery attempt may be: a signed request replayed later is refused. */
const FRESH_MS = 5 * 60_000
/** Plain pages a timeline by 100 at most. */
const ENTRIES_PER_PAGE = 100
const PRIORITIES = ['urgent', 'high', 'normal', 'low']

/** What Plain's API refused, by its code: `FORBIDDEN` for a key without the permission. */
export class PlainError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
const forbidden = (error: unknown) => error instanceof PlainError && error.code === 'FORBIDDEN'

/** Who did something in Plain, as a webhook (`actorType`) and the API (`__typename`) both name them: by the ID of what they are. */
type Actor = { userId?: string; machineUserId?: string; customerId?: string } | null | undefined
type Attachment = { id: string; fileName: string; fileSizeBytes?: number; fileMimeType?: string }
type Label = { labelType?: { name?: string } }
/** A thread as the API returns it, which is what its labels on the board are read from. */
type Thread = {
  id: string; ref: string; url: string; title: string; description?: string | null
  priority: number; status: string; externalId?: string | null
  tier?: { name?: string } | null; labels: Label[]; createdBy?: Actor
}

const Webhook = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  workspaceId: z.string().min(1),
  webhookMetadata: z.looseObject({ webhookDeliveryAttemptTimestamp: z.string() }),
  payload: z.looseObject({ thread: z.looseObject({ id: z.string().min(1) }).optional() }),
})
/** A message as each of Plain's message events carries it, under the key its kind names. */
type Said = {
  timelineEntryId: string; createdBy?: Actor; attachments?: Attachment[]
  markdownContent?: string | null; textContent?: string | null; text?: string | null; resolvedText?: string; markdown?: string | null
}
type Payload = {
  thread: { id: string; previewText?: string | null; customer?: { id?: string; fullName?: string }; createdBy?: Actor; statusChangedBy?: Actor; updatedBy?: Actor }
  email?: Said; chat?: Said; slackMessage?: Said; discordMessage?: Said; msTeamsMessage?: Said; note?: Said
}

/** Plain's message events: the payload key each one's message is under, and how it was said. */
const MESSAGES: Record<string, { key: keyof Omit<Payload, 'thread'>; context: string }> = {
  'thread.email_received': { key: 'email', context: 'email' },
  'thread.email_sent': { key: 'email', context: 'email' },
  'thread.chat_received': { key: 'chat', context: 'chat' },
  'thread.chat_sent': { key: 'chat', context: 'chat' },
  'thread.slack_message_received': { key: 'slackMessage', context: 'slack' },
  'thread.slack_message_sent': { key: 'slackMessage', context: 'slack' },
  'thread.discord_message_received': { key: 'discordMessage', context: 'discord' },
  'thread.discord_message_sent': { key: 'discordMessage', context: 'discord' },
  'thread.ms_teams_message_received': { key: 'msTeamsMessage', context: 'ms_teams' },
  'thread.ms_teams_message_sent': { key: 'msTeamsMessage', context: 'ms_teams' },
  'thread.note_created': { key: 'note', context: 'note' },
}
const LIFECYCLE: Record<string, { type: string; by: 'createdBy' | 'statusChangedBy' | 'updatedBy' }> = {
  'thread.thread_created': { type: 'thread.created', by: 'createdBy' },
  'thread.thread_status_transitioned': { type: 'thread.status_changed', by: 'statusChangedBy' },
  'thread.thread_labels_changed': { type: 'thread.labels_changed', by: 'updatedBy' },
  'thread.thread_priority_changed': { type: 'thread.priority_changed', by: 'updatedBy' },
}

const SYSTEM: ExternalAuthor = { id: 'plain:system', handle: 'plain', name: 'Plain', avatar: null, isBot: true }
const encoder = new TextEncoder()

/** Whether `signature` is the body's HMAC-SHA256 under `secret`, in hex, as Plain signs a request. */
async function signedBy(secret: string, body: string, signature: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const bytes = Uint8Array.from(signature.match(/../g)!, (pair) => Number.parseInt(pair, 16))
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode(body))
}

/** Whether two strings are the same, in time that doesn't say where they differ. */
function same(a: string, b: string): boolean {
  const [x, y] = [encoder.encode(a), encoder.encode(b)]
  let differ = x.length ^ y.length
  for (let i = 0; i < x.length; i++) differ |= x[i]! ^ (y[i] ?? 0)
  return differ === 0
}

/**
 * A thread's properties as board labels: `plain.case` (its ID), `plain.ref` (`T-123`),
 * `plain.external` (your own ID for it), `plain.status`, `priority`, `tier`, and a label per
 * Plain label (`tag.billing`). The single keys are unset by name when the thread has none;
 * `tag.` is a prefix the mirror owns, so a key under it that Plain doesn't have goes.
 */
function propertiesOf(thread: Thread): { labels: Record<string, string>; unset: string[]; owns: string[] } {
  const labels: Record<string, string> = { 'plain.case': thread.id, 'plain.ref': thread.ref, 'plain.status': thread.status.toLowerCase() }
  const unset: string[] = []
  const set = (key: string, value: string | null | undefined) => {
    if (value) labels[key] = value.replace(/\p{Cc}/gu, '').slice(0, 256)
    else unset.push(key)
  }
  set('plain.external', thread.externalId)
  set('priority', PRIORITIES[thread.priority])
  set('tier', thread.tier?.name ? slug(thread.tier.name) : null)
  for (const label of thread.labels) {
    const tag = tagOf('tag', label.labelType?.name)
    if (tag) labels[tag[0]] = tag[1]
  }
  return { labels, unset, owns: ['tag.'] }
}

/** A thread's ID from what names it natively: `w_…:th_…`, as the board keeps it. */
const threadIn = (target: string) => target.slice(target.indexOf(':') + 1)

/** What names a thread: its ID, alone, after its workspace, or in a link to it, or its ref (`T-123`). */
function named(target: string): { id: string } | { ref: string } | null {
  const id = /(?:^|[:/])(th_[0-9A-Za-z]+)(?:[/?#]|$)/.exec(target.trim())
  if (id) return { id: id[1]! }
  return /^T-\d+$/i.test(target.trim()) ? { ref: target.trim().toUpperCase() } : null
}

const ACTOR = '__typename ... on UserActor { userId } ... on MachineUserActor { machineUserId } ... on CustomerActor { customerId } ... on DeletedCustomerActor { customerId }'
const THREAD = `id ref url title description priority status externalId tier { name } labels { labelType { name } } createdBy { ${ACTOR} }`
const ATTACHMENTS = 'attachments { id fileName }'
// Each kind's text under a name of its own: the same field on two kinds of entry isn't always the same type.
const ENTRY = `__typename
  ... on EmailEntry { email: markdownContent emailText: textContent ${ATTACHMENTS} }
  ... on ChatEntry { chat: text ${ATTACHMENTS} }
  ... on NoteEntry { note: markdown noteText: text ${ATTACHMENTS} }
  ... on SlackMessageEntry { slack: text ${ATTACHMENTS} }
  ... on SlackReplyEntry { slack: text ${ATTACHMENTS} }
  ... on MSTeamsMessageEntry { teams: markdownContent teamsText: text ${ATTACHMENTS} }
  ... on DiscordMessageEntry { discord: markdownContent ${ATTACHMENTS} }`
type Entry = {
  id: string; timestamp: { iso8601: string }; llmText?: string | null; actor: Actor
  entry: { __typename: string; attachments?: Attachment[] } & Record<string, unknown>
}
type Page = { hasNextPage: boolean; endCursor?: string | null }

export class PlainProvider extends SyncProvider<PlainEvent> {
  private readonly secret: string
  private readonly apiKey: string
  private readonly basicAuth: string | null
  private readonly people = new Map<string, Promise<ExternalAuthor>>()
  private workspace: Promise<string> | null = null

  constructor(options: PlainOptions, sync: SyncFn<PlainEvent>) {
    // A Plain thread starts with a customer, so a board root never opens one.
    super({ platform: 'plain', person: options.person }, sync)
    if (!options.secret || !options.apiKey) throw new Error('plain needs the request signing secret and a machine user API key')
    this.secret = options.secret
    this.apiKey = options.apiKey
    this.basicAuth = options.basicAuth ? `Basic ${btoa(options.basicAuth)}` : null
  }

  // --- Plain's API ------------------------------------------------------------------

  /** One query or mutation, as the machine user. A refusal throws a `PlainError` with Plain's code. */
  private async api<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const response = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ query, variables }),
    })
    const body = (await response.json().catch(() => null)) as { data?: T | null; errors?: { message?: string; extensions?: { code?: string } }[] } | null
    const refused = body?.errors?.[0]
    if (refused) throw new PlainError(refused.extensions?.code ?? 'error', refused.message ?? 'Plain refused the request')
    if (!response.ok || !body?.data) throw new PlainError(`http_${response.status}`, `Plain answered ${response.status}`)
    return body.data
  }

  /** A mutation's result, or its error thrown: Plain returns a mutation's refusal beside the result. */
  private async mutate<T extends object = object>(name: string, input: string, fields: string, variables: Record<string, unknown>): Promise<T> {
    const data = await this.api<Record<string, T & { error?: { message: string; code: string; type?: string } | null }>>(
      `mutation BoardPlain_${name}($input: ${input}!) { ${name}(input: $input) { ${fields} error { message code type } } }`,
      { input: variables },
    )
    const result = data[name]!
    if (result.error) throw new PlainError(result.error.type === 'FORBIDDEN' ? 'FORBIDDEN' : result.error.code, result.error.message)
    return result
  }

  /** The workspace the API key is for: the one channel a Plain entry has. */
  private workspaceId(): Promise<string> {
    return (this.workspace ??= this.once(() => (this.workspace = null), async () => {
      const { myWorkspace } = await this.api<{ myWorkspace: { id: string } | null }>('query BoardPlainWorkspace { myWorkspace { id } }')
      if (!myWorkspace) throw new Error("Plain didn't say which workspace the API key is for")
      return myWorkspace.id
    }))
  }

  /** An answer asked for once, and asked again after a failure. */
  private once<T>(forget: () => void, ask: () => Promise<T>): Promise<T> {
    const asked = ask()
    asked.catch(forget)
    return asked
  }

  /** A thread by its ID, or null when Plain has none. */
  private async thread(id: string, fields = THREAD): Promise<Thread | null> {
    return (await this.api<{ thread: Thread | null }>(`query BoardPlainThread($id: ID!) { thread(threadId: $id) { ${fields} } }`, { id })).thread
  }

  /**
   * Who an actor is on the board. Plain names a user, a machine user, or a customer by ID alone,
   * so their name is asked for once; with a key that can't read it, they go by their ID.
   */
  private author(actor: Actor, known: { id?: string; name?: string | null } = {}): Promise<ExternalAuthor> {
    const id = actor?.userId ?? actor?.machineUserId ?? actor?.customerId
    if (!id) return Promise.resolve(SYSTEM)
    const called = (name: string | null | undefined, avatar: string | null = null): ExternalAuthor =>
      ({ id: `plain:user:${id}`, handle: name?.trim() || id, name: name?.trim() || id, avatar, isBot: actor?.machineUserId !== undefined })
    if (known.id === id && known.name?.trim()) return Promise.resolve(called(known.name))
    const cached = this.people.get(id)
    if (cached) return cached
    if (this.people.size >= 1000) this.people.clear()
    const lookup = async (): Promise<ExternalAuthor> => {
      try {
        if (actor?.userId) {
          const { user } = await this.api<{ user: { fullName: string; avatarUrl?: string | null } | null }>('query BoardPlainUser($id: ID!) { user(userId: $id) { fullName avatarUrl } }', { id })
          return called(user?.fullName, user?.avatarUrl ?? null)
        }
        if (actor?.machineUserId) {
          const { machineUser } = await this.api<{ machineUser: { fullName: string } | null }>('query BoardPlainMachineUserById($id: ID!) { machineUser(machineUserId: $id) { fullName } }', { id })
          return called(machineUser?.fullName)
        }
        const { customer } = await this.api<{ customer: { fullName: string } | null }>('query BoardPlainCustomer($id: ID!) { customer(customerId: $id) { fullName } }', { id })
        return called(customer?.fullName)
      } catch (error) {
        if (!forbidden(error)) throw error
        return called(null)
      }
    }
    const asked = this.once(() => this.people.delete(id), lookup)
    this.people.set(id, asked)
    return asked
  }

  // --- from Plain -------------------------------------------------------------------

  override async receive(key: string, request: Request, emit: Receive): Promise<Response> {
    if (this.basicAuth !== null && !same(request.headers.get('authorization') ?? '', this.basicAuth)) return new Response('unauthorized', { status: 401 })
    const text = await request.text()
    if (!(await signedBy(this.secret, text, request.headers.get('plain-request-signature') ?? ''))) return new Response('invalid signature', { status: 401 })
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return new Response('invalid body', { status: 400 })
    }
    const webhook = Webhook.safeParse(parsed)
    if (!webhook.success) return new Response('invalid body', { status: 400 })
    // Plain stamps each attempt, so a retry is fresh and a replay isn't.
    const sentAt = Date.parse(webhook.data.webhookMetadata.webhookDeliveryAttemptTimestamp)
    if (!(Math.abs(Date.now() - sentAt) <= FRESH_MS)) return new Response('stale delivery', { status: 401 })
    const { id, type, workspaceId } = webhook.data
    const payload = webhook.data.payload as unknown as Payload
    if (!payload.thread) return new Response('ok')
    const at = { channel: `${key}:${workspaceId}`, thread: `${key}:${workspaceId}:${payload.thread.id}` }
    const event = MESSAGES[type] ? await this.message(at, payload, MESSAGES[type]) : LIFECYCLE[type] ? await this.lifecycle(at, payload, LIFECYCLE[type]) : null
    // Plain's event ID is the same on every attempt to deliver it.
    if (event) await emit({ event, raw: parsed, dedupe: id })
    return new Response('ok')
  }

  /** A customer's message, the team's answer, or a note, as a message in the thread's board thread. */
  private async message(at: { channel: string; thread: string }, payload: Payload, { key, context }: (typeof MESSAGES)[string]): Promise<ExternalEvent | null> {
    const said = payload[key]
    if (!said?.timelineEntryId) return null
    const customer = { id: payload.thread.customer?.id, name: payload.thread.customer?.fullName }
    const { text, mentioned } = await this.mentions(said.markdownContent ?? said.markdown ?? (said.resolvedText || said.text) ?? said.textContent ?? '')
    const files = (said.attachments ?? []).map((file): ExternalFile => ({
      type: file.fileMimeType?.startsWith('image/') ? 'image' : 'file',
      name: file.fileName, mimeType: file.fileMimeType, size: file.fileSizeBytes, fetchMetadata: { attachment: file.id },
    }))
    return {
      kind: 'message', ...at, subthread: null, message: said.timelineEntryId, isRoot: false, text, context,
      author: await this.author(said.createdBy, customer),
      ...(files.length ? { files: files.slice(0, 20) } : {}),
      ...(mentioned.length ? { mentioned } : {}),
    }
  }

  /** A note's mentions (`<@u_…>`, `<@mu_…>`) as the board writes one, with who each is. */
  private async mentions(text: string): Promise<{ text: string; mentioned: ExternalAuthor[] }> {
    const ids = [...new Set([...text.matchAll(/<@(m?u_[0-9A-Za-z]+)>/g)].map((match) => match[1]!))].slice(0, 50)
    const mentioned = await Promise.all(ids.map((id) => this.author(id.startsWith('mu_') ? { machineUserId: id } : { userId: id })))
    return { text: text.replace(/<@(m?u_[0-9A-Za-z]+)>/g, (token, id: string) => (ids.includes(id) ? `@[plain:user:${id}]` : token)), mentioned }
  }

  /**
   * A thread opening or changing, as its root's labels. They're read from Plain as the event
   * arrives, not from the event: a webhook carries neither the thread's ref nor its tier, and one
   * Plain delivers late would set what the thread no longer is.
   */
  private async lifecycle(at: { channel: string; thread: string }, payload: Payload, { type, by }: (typeof LIFECYCLE)[string]): Promise<ExternalEvent | null> {
    const thread = await this.thread(payload.thread.id)
    if (!thread) return null
    const created = type === 'thread.created'
    return {
      kind: 'lifecycle', ...at, type,
      title: `${thread.ref}: ${thread.title}`, url: thread.url,
      // What it opened with: the preview moves on to whatever was said last.
      body: thread.description?.trim() || (created ? payload.thread.previewText?.trim() : null) || null,
      ...propertiesOf(thread),
      reply: null,
      // A thread the board hasn't seen comes in when it next changes, unless it's done: closing old threads in bulk brings none in.
      createRoot: created || thread.status !== 'DONE',
      author: await this.author(payload.thread[by], { id: payload.thread.customer?.id, name: payload.thread.customer?.fullName }),
    }
  }

  /** A thread's root, for a message that arrives before the board has seen its thread. */
  override async fetchRoot(target: string): Promise<SyncRoot | null> {
    const thread = await this.thread(threadIn(target))
    if (!thread) return null
    return {
      text: [`${thread.ref}: ${thread.title}\n${thread.url}`, thread.description?.trim()].filter(Boolean).join('\n\n'),
      labels: propertiesOf(thread).labels,
      author: await this.author(thread.createdBy),
      raw: { thread: { id: thread.id, ref: thread.ref, url: thread.url, title: thread.title } },
    }
  }

  override async fetchFile(file: ExternalFile): Promise<Uint8Array | null> {
    const url = await this.downloadUrl(file.fetchMetadata?.attachment)
    if (!url) return null
    const response = await fetch(url)
    // By its ID, not its name: a customer named the file, and this is logged.
    if (!response.ok) throw new Error(`Plain answered ${response.status} for attachment ${file.fetchMetadata?.attachment}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  /**
   * A link an attachment downloads from, for three minutes. Null with a key that may not
   * download, and for a file Plain's scan found infected, which stays in Plain.
   */
  private async downloadUrl(attachment: string | undefined): Promise<string | null> {
    if (!attachment) return null
    try {
      const made = await this.mutate<{ attachmentDownloadUrl?: { downloadUrl: string } | null; attachmentVirusScanResult?: string | null }>(
        'createAttachmentDownloadUrl', 'CreateAttachmentDownloadUrlInput', 'attachmentDownloadUrl { downloadUrl } attachmentVirusScanResult', { attachmentId: attachment },
      )
      return made.attachmentVirusScanResult === 'INFECTED' ? null : made.attachmentDownloadUrl?.downloadUrl ?? null
    } catch (error) {
      if (!forbidden(error)) throw error
      return null
    }
  }

  // --- targets ----------------------------------------------------------------------

  override async resolveChannel(name: string): Promise<string> {
    const workspace = await this.workspaceId()
    if (name !== workspace) throw new UnreadableError('channel_not_found', `the API key is for Plain workspace ${workspace}, not ${name}`)
    return workspace
  }

  /** Where a sync function would `start` a thread: the workspace, which the board then refuses, since Plain's threads start with a customer. */
  override async resolveTarget(target: string): Promise<ResolvedTarget> {
    const workspace = await this.resolveChannel(target)
    return { target: workspace, channel: workspace, kind: 'channel' }
  }

  override inboxChannel(_key: string, thread: string): string {
    return thread.slice(0, thread.lastIndexOf(':'))
  }

  override locate(url: string): { thread: string; message: string | null } | null {
    const found = /^https:\/\/app\.plain\.com\/workspace\/(w_[0-9A-Za-z]+)\/thread\/(th_[0-9A-Za-z]+)(?:[/?#]|$)/.exec(url)
    return found ? { thread: `${found[1]}:${found[2]}`, message: null } : null
  }

  /** A thread's link: Plain links threads, not the messages in them. */
  override async url(thread: string): Promise<string | null> {
    return (await this.thread(threadIn(thread), 'url'))?.url ?? null
  }

  // --- to Plain: nothing ------------------------------------------------------------

  /**
   * The board writes nothing to Plain. A thread there has more than one way to be written in,
   * and one of them reaches a customer: which a board message is, if any, is for the sync
   * function to do with Plain's API, not for `deliver` to guess.
   */
  override async post(): Promise<ProviderDelivery> {
    throw new Error("plain() writes nothing to Plain: call Plain's API from the sync function instead of deliver()")
  }

  /** Nobody's told what a middleware responded to an import it dropped: its author is a customer, or a teammate in Plain. */
  override async respond(): Promise<void> {}

  // --- on demand --------------------------------------------------------------------

  /**
   * A thread, read on demand: what it is, then everything said in it, oldest first, each file
   * with a link that downloads it for three minutes. Nothing is synced or stored.
   */
  override async read(target: string, { limit, after }: { limit: number; after: string | null }): Promise<SourceRead> {
    const wanted = named(target)
    if (!wanted) throw new UnreadableError('invalid_target', `can't read ${target} from Plain: name a thread by its ID (th_…), its ref (T-123), or its link`)
    type Read = Thread & { timelineEntries: { edges: { node: Entry }[]; pageInfo: Page } }
    const fields = `${THREAD} timelineEntries(first: $first, after: $after) { edges { node { id timestamp { iso8601 } llmText actor { ${ACTOR} } entry { ${ENTRY} } } } pageInfo { hasNextPage endCursor } }`
    const variables = { first: Math.min(limit, ENTRIES_PER_PAGE), after }
    const thread = 'ref' in wanted
      ? (await this.api<{ threadByRef: Read | null }>(`query BoardPlainReadByRef($ref: String!, $first: Int!, $after: String) { threadByRef(ref: $ref) { ${fields} } }`, { ...wanted, ...variables })).threadByRef
      : (await this.api<{ thread: Read | null }>(`query BoardPlainRead($id: ID!, $first: Int!, $after: String) { thread(threadId: $id) { ${fields} } }`, { ...wanted, ...variables })).thread
    if (!thread) throw new UnreadableError('channel_not_found', `no Plain thread ${target}`)
    const entries = thread.timelineEntries.edges.map((edge) => edge.node)
    const said = await Promise.all(entries.map(async (node): Promise<SourceMessage | null> => {
      const entry = node.entry
      // What was said, as Plain keeps it for its kind, or as Plain writes any entry out for a reader.
      const text = [entry.email, entry.emailText, entry.chat, entry.note, entry.noteText, entry.slack, entry.teams, entry.teamsText, entry.discord, node.llmText]
        .find((value): value is string => typeof value === 'string' && value.trim() !== '')
      // A change of status or labels says nothing and carries nothing. A message that's only its files is still one.
      if (!text && !entry.attachments?.length) return null
      const files = await Promise.all((entry.attachments ?? []).map(async (file) => ({ name: file.fileName, url: await this.downloadUrl(file.id) })))
      return { id: node.id, thread: thread.id, author: (await this.author(node.actor)).name, text: text ?? '', createdAt: node.timestamp.iso8601, replies: 0, files }
    }))
    const messages = said.filter((message) => message !== null)
    const { labels } = propertiesOf(thread)
    const properties = [labels['plain.status'], labels.priority, labels.tier, ...thread.labels.map((label) => label.labelType?.name)].filter(Boolean)
    const head: SourceMessage = {
      id: thread.id, thread: thread.id, author: (await this.author(thread.createdBy)).name,
      text: [`${thread.ref}: ${thread.title}\n${properties.join(' · ')}\n${thread.url}`, thread.description?.trim()].filter(Boolean).join('\n\n'),
      createdAt: null, replies: 0, files: [],
    }
    const page = thread.timelineEntries.pageInfo
    return {
      channel: await this.workspaceId(), name: null, thread: thread.id,
      messages: after === null ? [head, ...messages] : messages,
      more: page.hasNextPage,
      next: page.hasNextPage ? page.endCursor ?? null : null,
    }
  }

  override event(context: SyncContext): PlainEvent {
    const base = envelope(this.platform, context.key, context.event, context.raw ?? {}, context.id)
    if (context.event.kind !== 'message') return PlainEvent.parse(base)
    const type = (context.raw as { type?: string } | null)?.type ?? ''
    return PlainEvent.parse({ ...base, type: type === 'thread.note_created' ? 'note' : type.endsWith('_sent') ? 'message.sent' : 'message.received' })
  }
}

export { into } from './fn.ts'
