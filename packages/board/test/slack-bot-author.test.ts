import { createHmac } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack } from '../src/sync/slack.ts'
import { channels } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'

afterEach(() => vi.restoreAllMocks())

/** Slack's bots, as `bots.info` answers for them. */
const BOTS: Record<string, object> = {
  B_DEPLOYS: { id: 'B_DEPLOYS', name: 'Deploys', icons: { image_72: 'https://avatars.test/deploys.png' } },
}

/** The real Slack adapter, with Slack's Web API answering from here, and what a signed webhook of `event` brings the board. */
async function received(event: Record<string, unknown>, asked: string[] = []): Promise<ReceivedEvent[]> {
  const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret' }
  vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown, options: unknown) => {
    asked.push(String(method))
    if (method === 'bots.info') {
      const bot = BOTS[(options as { bot: string }).bot]
      return bot ? { ok: true, bot } : Promise.reject(Object.assign(new Error('bot_not_found'), { data: { error: 'bot_not_found' } }))
    }
    if (method === 'users.info') return Promise.reject(Object.assign(new Error('user_not_found'), { data: { error: 'user_not_found' } }))
    if (method === 'auth.test') return { ok: true, user_id: 'U_BOT', bot_id: 'B_BOT', team_id: 'T1' }
    if (method === 'conversations.replies') return { ok: true, messages: [] }
    throw new Error(`Unexpected Slack API call: ${method}`)
  })
  const adapter = createSlackAdapter(config)
  const provider = slack({ adapter }, channels({ C1: 'dev' }))
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify({ type: 'event_callback', team_id: 'T1', event_id: `Ev${String(event.ts)}`, event: { channel: 'C1', channel_type: 'channel', team: 'T1', ...event } })
  const signature = createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${body}`).digest('hex')
  const request = new Request('https://board.test/webhooks/slack', {
    method: 'POST', body, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` },
  })
  const events: ReceivedEvent[] = []
  const response = await provider.receive('slack', request, async (received) => void events.push(received))
  expect(response.status).toBe(200)
  return events
}

const author = async (event: Record<string, unknown>) => ((await received({ type: 'message', subtype: 'bot_message', text: 'deployed', ...event }))[0]?.event as { author?: unknown } | undefined)?.author

// An app that answers a slash command, or posts through an incoming webhook, has no user: Slack sends its bot ID.
it('names an app that posts with no user as its message names it', async () => {
  expect(await author({ ts: '200.1', bot_id: 'B_DEPLOYS', bot_profile: { name: 'Deploys bot', icons: { image_72: 'https://avatars.test/in-message.png' } } })).toEqual({
    id: 'slack:user:B_DEPLOYS', handle: 'Deploys bot', name: 'Deploys bot', avatar: 'https://avatars.test/in-message.png', isBot: true,
  })
})

it("names an app whose message doesn't name it from Slack's record of the bot", async () => {
  expect(await author({ ts: '200.2', bot_id: 'B_DEPLOYS' })).toEqual({
    id: 'slack:user:B_DEPLOYS', handle: 'Deploys', name: 'Deploys', avatar: 'https://avatars.test/deploys.png', isBot: true,
  })
})

it('names a bot Slack will not describe by its ID', async () => {
  expect(await author({ ts: '200.3', bot_id: 'B_GONE' })).toEqual({ id: 'slack:user:B_GONE', handle: 'B_GONE', name: 'B_GONE', avatar: null, isBot: true })
})

it('keeps the name and picture a webhook posts under', async () => {
  expect(await author({ ts: '200.4', bot_id: 'B_DEPLOYS', username: 'release-bot', icons: { image_48: 'https://avatars.test/release.png' } })).toEqual({
    id: 'slack:user:B_DEPLOYS', handle: 'release-bot', name: 'release-bot', avatar: 'https://avatars.test/release.png', isBot: true,
  })
})

it("leaves a bot that posts as its own user to Slack's record of that user", async () => {
  const asked: string[] = []
  const [got] = await received({ type: 'message', ts: '200.5', user: 'U_APP', bot_id: 'B_DEPLOYS', text: 'deployed' }, asked)
  expect((got?.event as { author?: unknown }).author).toMatchObject({ id: 'slack:user:U_APP', isBot: true })
  expect(asked).not.toContain('bots.info')
})
