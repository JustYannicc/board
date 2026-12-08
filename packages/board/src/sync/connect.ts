// `@vercel/board/sync-connect`: a Vercel Connect connector's events, as Connect forwards them, onto a board.
import { z } from 'zod'
import type { ExternalAuthor, ExternalFile } from '../contract/external.ts'
import { HttpError, unauthorized } from '../server/errors.ts'
import { ownProjectId } from '../server/identity.ts'
import { vercelClaims } from '../server/tokens.ts'
import { envelope, eventSchema } from './events.ts'
import type { SyncFn } from './fn.ts'
import { SyncProvider, type Receive, type ResolvedTarget, type SyncContext } from './provider.ts'

/**
 * An event as Connect forwarded it: the connector it came through, what Connect made of it, and
 * its body as the service sent it.
 */
export const ConnectDelivery = z.object({
  connector: z.string().min(1),
  /** The service the connector is for, as Connect names it: `jira`. */
  service: z.string().min(1),
  /** The event's type as its service names it (`jira:issue_created`), or the service's name for one Connect couldn't name. */
  name: z.string().min(1),
  /** The service's own ID for the event, or a hash of its body for one Connect couldn't tell apart. */
  id: z.string().min(1),
  contentType: z.string().min(1),
  body: z.string(),
})
export type ConnectDelivery = z.infer<typeof ConnectDelivery>

const eventOf = (platform: string) => eventSchema(platform, 'event').options[0].extend({ name: z.string().min(1), raw: ConnectDelivery.nullable() })
/**
 * A connector's event on its way in: `name` is its type (`jira:issue_created`), and `raw` the
 * delivery, with its body as sent. `raw` is null for one too big for the board's inbox to keep.
 */
export type ConnectEvent = z.infer<ReturnType<typeof eventOf>>

export type ConnectOptions = {
  /**
   * Whether each event's message carries the event, as its service sent it, as a file:
   * `event.json`, or `event.txt` for a body that isn't JSON. Without it, nothing of an event's
   * body lands unless the sync function writes it.
   */
  raw?: boolean
}

/** The headers Connect names an event with, beside the body it forwards: the service's ID for it, and its type. */
const EVENT_ID = 'x-trigger-event-id'
const EVENT_TYPE = 'x-trigger-event-type'

/** An ID the board can key a message by: the service's own when it is short, or a hash of it. */
const ID_MAX = 128
const NAME_MAX = 200
/** What a board keeps of a platform's ID for a channel or a thread. */
const TARGET_MAX = 300
/** A connector's name is its events' author's on the board, and a board keeps a name of up to 128 characters. */
const CONNECTOR_MAX = 128

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A header's value, when it says something. */
const said = (request: Request, name: string): string | null => request.headers.get(name)?.trim() || null

/** The service a connector is for, by its name: `jira` for `jira/acme`, which is how Connect names one. */
const serviceOf = (connector: string) => connector.split('/')[0] || connector

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'connector'

/**
 * What Connect vouches for when it forwards a trigger: its destination project's own token, which
 * names the connector the event came through. One made out to another project, another
 * environment, or another connector is refused, and so is every request where this deployment
 * can't tell its own project and environment.
 */
async function forwardedBy(request: Request, connector: string): Promise<{ service: string }> {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!token) throw unauthorized('no token: Vercel Connect forwards a trigger with one')
  const claims = await vercelClaims(token)
  const project = await ownProjectId()
  const environment = process.env.VERCEL_TARGET_ENV || process.env.VERCEL_ENV
  if (!project || !environment) throw unauthorized("this deployment can't tell its own project and environment, so it takes no trigger")
  if (claims.project_id !== project || claims.environment !== environment) throw unauthorized("a token for another project or environment than this deployment's")
  const trigger = (claims.trigger ?? null) as { uid?: unknown; projectUid?: unknown; service?: unknown } | null
  if (!trigger || (trigger.uid !== connector && trigger.projectUid !== connector)) throw unauthorized(`not a trigger of ${connector}`)
  return { service: typeof trigger.service === 'string' && trigger.service !== '' ? trigger.service : serviceOf(connector) }
}

/**
 * Brings a Vercel Connect connector's events onto the board: `connector` is its name (`jira/acme`),
 * and `sync` what each event does. Connect verifies each event with its service and forwards it
 * here. An event's text is its type (`jira:issue_created`) and nothing of its body: a function of
 * your own reads the body at `sync.event.raw.body` and writes what lands, and `raw: true` attaches
 * the event to its message as a file. Nothing goes back: a connector's events only come in.
 */
export function connector(name: string, sync: SyncFn<ConnectEvent>, options: ConnectOptions = {}): ConnectProvider {
  return new ConnectProvider(name, sync, options)
}

export class ConnectProvider extends SyncProvider<ConnectEvent> {
  readonly connector: string
  /** Whether an event's message carries the event as a file: `ConnectOptions.raw`. */
  readonly raw: boolean
  private readonly schema: ReturnType<typeof eventOf>

  constructor(connector: string, sync: SyncFn<ConnectEvent>, options: ConnectOptions = {}) {
    if (typeof connector !== 'string' || connector === '') throw new Error("connector() needs a Vercel Connect connector's name, like jira/acme")
    if (connector.length > CONNECTOR_MAX) throw new Error(`connector() takes a connector's name of up to ${CONNECTOR_MAX} characters: this one has ${connector.length}`)
    super({ platform: serviceOf(connector).slice(0, 64) }, sync)
    this.connector = connector
    this.raw = options.raw === true
    this.schema = eventOf(this.platform)
  }

  async receive(key: string, request: Request, emit: Receive): Promise<Response> {
    // Nothing of the body is read before Connect's token is verified.
    let service: string
    try {
      ;({ service } = await this.forwarded(request))
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) return new Response(error.message, { status: 401 })
      throw error
    }
    const body = await request.text()
    const given = said(request, EVENT_ID)
    const id = given !== null && given.length <= ID_MAX ? given : await hashOf(given ?? body)
    const name = (said(request, EVENT_TYPE) ?? service).slice(0, NAME_MAX)
    const contentType = (said(request, 'content-type') ?? 'application/octet-stream').slice(0, 255)
    const delivery: ConnectDelivery = { connector: this.connector, service, name, id, contentType, body }
    const channel = `${key}:${this.connector}`
    // Each event is a thread of its own: only its service knows what it is about. One whose ID
    // doesn't fit beside the connector's name goes by a hash of both, so no two share a thread.
    const thread = `${channel}:${id}`
    await emit({
      dedupe: id,
      raw: delivery,
      event: {
        kind: 'message',
        channel,
        thread: thread.length <= TARGET_MAX ? thread : `${key}:${await hashOf(thread)}`,
        subthread: null,
        message: id,
        isRoot: true,
        // The event's type, and nothing of its body: what a message says of it is its function's to write.
        text: name,
        context: null,
        author: this.author(),
        // An event with no body has nothing to attach.
        ...(this.raw && body !== '' ? { files: [fileOf(delivery)] } : {}),
      },
    })
    return new Response(null, { status: 200 })
  }

  /**
   * Who vouches for a request, and the service the connector is for. Here it is Connect, by its
   * destination project's token. A host that takes Connect's events another way, and checked
   * them before they got here, says so in its place.
   */
  protected forwarded(request: Request): Promise<{ service: string }> {
    return forwardedBy(request, this.connector)
  }

  /** Who a connector's events are by: the connector itself, since only its service knows who did what. */
  private author(): ExternalAuthor {
    const name = this.connector.slice(this.connector.indexOf('/') + 1)
    // Its handle is its own part of the name, as a person's is on their platform: Vercel's board shows it under the service, so `jira/acme`.
    return { id: `${this.platform}:user:${slug(name)}`, handle: slug(name), name: this.connector, avatar: null, isBot: true }
  }

  /** The event's body, as the inbox kept it: the file a message of this connector's carries. */
  override async fetchFile(_file: ExternalFile, raw?: unknown): Promise<Uint8Array | null> {
    const delivery = ConnectDelivery.safeParse(raw)
    return delivery.success ? new TextEncoder().encode(delivery.data.body) : null
  }

  override inboxChannel(key: string): string {
    return `${key}:${this.connector}`
  }

  async resolveChannel(name: string): Promise<string> {
    return name
  }

  async resolveTarget(): Promise<ResolvedTarget> {
    throw new Error("A connector's events only come in: a board thread syncs to none")
  }

  async post(): Promise<never> {
    throw new Error("A connector's events only come in: nothing is sent back")
  }

  /** Nobody's told what a middleware responded to an import it dropped: a connector's events only come in. */
  override async respond(): Promise<void> {}

  override event(context: SyncContext): ConnectEvent {
    // An inbox may keep an event without a delivery too big for it: its type is still its text.
    const kept = ConnectDelivery.safeParse(context.raw)
    const raw = kept.success ? kept.data : null
    const name = raw?.name ?? (context.event.kind === 'message' ? context.event.text : this.platform)
    return this.schema.parse({ ...envelope(this.platform, context.key, context.event, raw, context.id), type: 'event', name })
  }
}

/** The event's body as a file, of the type it was sent as: `event.json` for JSON, as nearly every service sends, and `event.txt` for anything else. */
function fileOf({ contentType, body }: ConnectDelivery): ExternalFile {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  return {
    type: 'file',
    name: /^application\/(?:[\w.-]+\+)?json$/.test(type) ? 'event.json' : 'event.txt',
    mimeType: type,
    size: new TextEncoder().encode(body).byteLength,
  }
}
