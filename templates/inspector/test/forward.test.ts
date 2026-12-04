import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answered, sameOrigin, sent, target } from '../lib/forward.ts'
import { teamOf } from '../lib/team.ts'

const at = (path: string) => target(`https://inspector.example.com${path}`)?.href ?? null

test("the board's routes go on to Vercel's API as they were asked", () => {
  assert.equal(at('/api/vercel/v1/messageboard/channels?teamId=team_1&limit=500'), 'https://api.vercel.com/v1/messageboard/channels?teamId=team_1&limit=500')
  assert.equal(at('/api/vercel/v2/messageboard/tasks?slug=acme'), 'https://api.vercel.com/v2/messageboard/tasks?slug=acme')
  // A channel's path is one segment, its slashes encoded: it goes on as written.
  assert.equal(at('/api/vercel/v1/messageboard/channels/www%2Fdocs/threads'), 'https://api.vercel.com/v1/messageboard/channels/www%2Fdocs/threads')
})

test("nothing else of Vercel's API is reached with the deployment's token", () => {
  for (const path of [
    '/api/vercel/v9/projects',
    '/api/vercel/v1/messageboardx',
    '/api/vercel/v3/messageboard/channels',
    '/api/vercel/v1/messageboard/../../v9/projects',
    '/api/vercel/v1/messageboard/%2e%2e/%2E%2E/v9/projects',
    '/api/vercel/v1/messageboard/..%2F..%2Fv9/projects',
    '/api/vercel/v1/messageboard/channels/..%2f..%2f..%2fv2%2fuser',
    '/api/vercel/v1/messageboard/%5C..%5Cv9',
    '/api/vercel/v1/messageboard/%E0%A4%A',
    '/api/vercel/v1/messageboard\\..\\..\\v9\\projects',
    '/api/vercel//evil.example.com/v1/messageboard',
    '/api/vercel',
    '/api/other/v1/messageboard',
  ])
    assert.equal(at(path), null, path)
})

const write = (headers: Record<string, string>) => new Request('https://inspector.example.com/api/vercel/v1/messageboard/messages', { method: 'POST', headers })

test("a write counts as the page's own only when the browser says it came from this deployment", () => {
  assert.equal(sameOrigin(write({ host: 'inspector.example.com', origin: 'https://inspector.example.com', 'sec-fetch-site': 'same-origin' })), true)
  assert.equal(sameOrigin(write({ host: 'inspector.example.com', origin: 'https://inspector.example.com' })), true)
  // Behind a proxy, the host the visitor asked for is the forwarded one.
  assert.equal(sameOrigin(write({ host: 'internal', 'x-forwarded-host': 'inspector.example.com', origin: 'https://inspector.example.com' })), true)
  assert.equal(sameOrigin(write({ host: 'inspector.example.com', origin: 'https://elsewhere.example.com' })), false)
  assert.equal(sameOrigin(write({ host: 'inspector.example.com', origin: 'https://inspector.example.com', 'sec-fetch-site': 'cross-site' })), false)
  assert.equal(sameOrigin(write({ host: 'inspector.example.com' })), false)
  assert.equal(sameOrigin(write({ host: 'inspector.example.com', origin: 'null' })), false)
})

test("a request goes on with what the handle said and the deployment's token, and nothing the visitor's browser added", () => {
  const headers = sent(
    write({
      'content-type': 'application/json',
      'x-board-profile': 'ada',
      'x-board-avatar': 'https://example.com/ada.png',
      'if-none-match': '"abc"',
      authorization: 'Bearer from-the-browser',
      cookie: '_vercel_jwt=secret',
      'x-vercel-oidc-token': 'another',
    }),
    'the-deployments-token',
  )
  assert.deepEqual(Object.fromEntries(headers), {
    authorization: 'Bearer the-deployments-token',
    'content-type': 'application/json',
    'if-none-match': '"abc"',
    'x-board-avatar': 'https://example.com/ada.png',
    'x-board-profile': 'ada',
  })
})

test('an answer comes back with what the handle reads, and no cookie', () => {
  const headers = answered(new Response('{}', { headers: { 'content-type': 'application/json', etag: '"abc"', 'retry-after': '2', 'x-ratelimit-reset': '9', 'set-cookie': 'a=b', 'x-vercel-id': 'iad1::1' } }))
  assert.deepEqual(Object.fromEntries(headers), { 'content-type': 'application/json', etag: '"abc"', 'retry-after': '2', 'x-ratelimit-reset': '9' })
})

test("the team is the one the deployment's token names", () => {
  const token = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`
  assert.equal(teamOf(token({ owner: 'acme', owner_id: 'team_123', project: 'inspector' })), 'team_123')
  assert.equal(teamOf(token({ owner: 'acme' })), null)
  assert.equal(teamOf('not a token'), null)
  assert.equal(teamOf(''), null)
})
