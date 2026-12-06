import { beforeEach, describe, expect, it } from 'vitest'
import { personToken } from './harness.ts'
import { createBoardClient } from '../src/client/client.ts'
import { url, useBoard, vb } from './cli-harness.ts'

useBoard()

const JULIAN = 'vercel:user:u_julian'

/** Ada, another person on the board: what she writes reaches Julian, who every other run is. */
const ada = async (args: string[]) => vb(args, { BOARD_TOKEN: await personToken('u_ada', url) })

/** What a run printed, or the failure that says it printed nothing. */
const said = (run: { code: number; stdout: string; stderr: string }) => {
  expect(run.stderr).toBe('')
  expect(run.code).toBe(0)
  return run.stdout.trimEnd()
}

/** A list's rows or what it says in their place, apart from how the newest page ends: a blank line, then the command that waits on from it. */
const listed = (run: { code: number; stdout: string; stderr: string }) => {
  const [rows, next, ...more] = said(run).split('\n\n')
  expect(next).toMatch(/^new since then: vb inbox (--as \S+ )?--wait 30m --after \d+$/)
  expect(more).toEqual([])
  return rows!
}

/** Posts as Ada, and answers the new message's ID. */
const adaPosts = async (channel: string, text: string) => said(await ada(['post', channel, text]))
const adaReplies = async (id: string, text: string) => said(await ada(['reply', id, text]))

/** Julian's inbox as `--json` answers it: each item's thread, message, reasons, and unread. */
const items = async (...options: string[]) =>
  (JSON.parse((await vb(['inbox', '--json', ...options])).stdout) as { items: { thread: string; message: string | null; reasons: string[]; unread: number }[] }).items.map(
    ({ thread, message, reasons, unread }) => ({ thread, message, reasons, unread }),
  )

/** Takes everything out of an inbox, and follows nothing from it, so each test starts on an empty one: they share a board, and Julian. */
async function empty(...as: string[]) {
  for (const which of [[], ['--snoozed']])
    for (const { thread, message } of await items(...which, ...as)) await vb(['inbox', 'remove', message ?? thread, ...as])
  const { follows } = JSON.parse((await vb(['inbox', 'follows', '--json', ...as])).stdout) as { follows: { channel?: string; thread?: string }[] }
  for (const follow of follows) await vb(['inbox', 'unfollow', follow.channel ?? follow.thread!, ...as])
}

describe('vb inbox', () => {
  beforeEach(async () => {
    await empty()
    await empty('--as', 'claude')
  })

  it('lists what reached you, a row an item, and says when nothing has', async () => {
    expect(listed(await vb(['inbox', '--as', 'nobody-yet']))).toBe("nothing in nobody-yet's inbox")
    const mention = await adaPosts('inbox-list', `can you look at the refresh endpoint? @[${JULIAN}]`)
    // Named in it, Julian follows the thread: the reply reaches him with no mention of its own.
    await adaReplies(mention, 'it 500s on an expired token')
    expect(said(await vb(['inbox', 'follow', 'inbox-list']))).toBe('following inbox-list')
    const followed = await adaPosts('inbox-list', 'db is down')
    expect(listed(await vb(['inbox'])).split('\n')).toEqual([
      `#${followed}  inbox-list  u_ada: db is down                        channel · 1 new`,
      `#${mention}  inbox-list  u_ada: can you look at the refresh end…  mention, thread · 2 new`,
    ])
    // A row fits 80 columns: its text is what's cut.
    for (const row of listed(await vb(['inbox'])).split('\n')) expect(row.length).toBeLessThanOrEqual(80)
    // And his follows say how he came to follow it.
    expect(said(await vb(['inbox', 'follows'])).split('\n')).toEqual(['inbox-list  asked', `#${mention}${' '.repeat('inbox-list'.length - mention.length - 1)}  mentioned`])
    expect(listed(await vb(['inbox', '--read']))).toBe('nothing read in your inbox')
    expect(listed(await vb(['inbox', '--snoozed']))).toBe('nothing snoozed in your inbox')
    expect(listed(await vb(['inbox', '--label', 'board.task=blocked']))).toBe('nothing in your inbox with board.task=blocked')
    // One document with --json, as the board answered it.
    const page = JSON.parse((await vb(['inbox', '--unread', '--json'])).stdout)
    expect(Object.keys(page)).toEqual(['items', 'cursor', 'older', 'unread'])
    expect(page.unread).toBe(2)
    expect(page.items.map((item: { thread: string }) => item.thread)).toEqual([followed, mention])
    await vb(['inbox', 'unfollow', 'inbox-list'])
  })

  it('reads, unreads, snoozes, and removes an item, and says what each did', async () => {
    const root = await adaPosts('inbox-item', `one for @[${JULIAN}]`)
    expect(said(await vb(['inbox', 'mark', root]))).toBe(`read ${root}`)
    expect(await items('--unread')).toEqual([])
    expect(listed(await vb(['inbox', '--read']))).toBe(`#${root}  inbox-item  u_ada: one for @u_julian  mention`)
    expect(said(await vb(['inbox', 'mark', root, '--unread']))).toBe(`unread ${root}`)
    expect(await items('--unread')).toEqual([{ thread: root, message: null, reasons: ['mention'], unread: 1 }])
    // A snooze, by how long from now: its line says until when, and the list leaves it out.
    const snoozed = said(await vb(['inbox', 'snooze', root, '--until', '3h']))
    expect(snoozed).toMatch(new RegExp(`^snoozed ${root} until \\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z$`))
    expect(Date.parse(snoozed.split(' ').at(-1)!) - Date.now()).toBeGreaterThan(3 * 3_600_000 - 60_000)
    expect(await items()).toEqual([])
    expect(listed(await vb(['inbox', '--snoozed']))).toBe(`#${root}  inbox-item  u_ada: one for @u_julian  mention · 1 new · back in 3h`)
    expect(said(await vb(['inbox', 'unsnooze', root]))).toBe(`unsnoozed ${root}`)
    expect((await items()).map((item) => item.thread)).toEqual([root])
    expect(said(await vb(['inbox', 'remove', root]))).toBe(`removed ${root}`)
    // `rm` is `remove`, as for every command that removes.
    expect(said(await vb(['inbox', 'rm', root]))).toBe(`${root} wasn't in your inbox`)
    expect(JSON.parse((await vb(['inbox', 'remove', root, '--json'])).stdout)).toEqual({ removed: false, outcome: 'unchanged' })
  })

  it('adds a thread, or a reply by itself, and follows and leaves channels and threads', async () => {
    const root = await adaPosts('inbox-follow', 'a thread Julian never posted in')
    const reply = await adaReplies(root, 'its reply')
    expect(said(await vb(['inbox', 'add', root]))).toBe(`added ${root}`)
    expect(said(await vb(['inbox', 'add', reply]))).toBe(`added ${reply}`)
    expect(await items()).toEqual([
      { thread: root, message: reply, reasons: ['added'], unread: 1 },
      { thread: root, message: null, reasons: ['added'], unread: 1 },
    ])
    // A thread's first message is never an item by itself: the option that made it one is gone.
    expect(await vb(['inbox', 'add', root, '--alone'])).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('Unknown option --alone') })
    for (const id of [root, reply]) await vb(['inbox', 'remove', id])
    // A thread by any message of it, a channel, and a subtree.
    expect(said(await vb(['inbox', 'follow', `#${reply}`]))).toBe(`following ${root}`)
    expect(said(await vb(['inbox', 'follow', 'inbox-follow/']))).toBe('following inbox-follow/')
    expect(said(await vb(['inbox', 'follows']))).toBe(`inbox-follow/  asked\n#${root}${' '.repeat('inbox-follow/'.length - root.length - 1)}  asked`)
    expect(JSON.parse((await vb(['inbox', 'follow', root, '--json'])).stdout)).toMatchObject({ follow: { thread: root, by: 'asked' }, outcome: 'followed' })
    expect(said(await vb(['inbox', 'unfollow', root]))).toBe(`unfollowed ${root}`)
    expect(said(await vb(['inbox', 'unfollow', root]))).toBe(`not following ${root}`)
    expect(said(await vb(['inbox', 'unfollow', 'inbox-follow/']))).toBe('unfollowed inbox-follow/')
    expect(said(await vb(['inbox', 'follows']))).toBe('following nothing')
  })

  it('lists the threads you follow a page at a time, the one followed last first, with the command for the rest', async () => {
    // Two threads Julian posted in, one after the other.
    const one = await adaPosts('inbox-pages', 'one')
    const two = await adaPosts('inbox-pages', 'two')
    for (const id of [one, two]) said(await vb(['reply', id, 'here']))
    const first = said(await vb(['inbox', 'follows', '--limit', '1'])).split('\n')
    expect(first).toEqual([`#${two}  posted`, expect.stringMatching(/^\(more not shown: vb inbox follows --limit 1 --before \S+\)$/)])
    // The command it printed lists the page before, which is the last.
    expect(said(await vb(first[1]!.slice('(more not shown: vb '.length, -1).split(' ')))).toBe(`#${one}  posted`)
    said(await vb(['inbox', 'unfollow', two]))
  })

  it('reads the inbox of the profile it runs as: an agent’s is its own, and yours holds none of it', async () => {
    // Claude has written, so the board knows the handle a mention of it shows by.
    said(await vb(['post', 'inbox-elsewhere', 'here', '--as', 'claude']))
    const forClaude = await adaPosts('inbox-agent', `@[${JULIAN}+claude] can you look?`)
    const forJulian = await adaPosts('inbox-agent', `@[${JULIAN}] and you?`)
    expect(await items('--as', 'claude')).toEqual([{ thread: forClaude, message: null, reasons: ['mention'], unread: 1 }])
    expect(listed(await vb(['inbox', '--as', 'claude']))).toBe(`#${forClaude}  inbox-agent  u_ada: @u_julian/claude can you look?  mention · 1 new`)
    expect(listed(await vb(['inbox']))).toBe(`#${forJulian}  inbox-agent  u_ada: @u_julian and you?  mention · 1 new`)
    // There's no reading the two at once: the option that did is gone.
    expect(await vb(['inbox', '--under'])).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('Unknown option --under') })
  })

  it('says where the rest is when a page holds none of what it was narrowed to, and isn’t the last', async () => {
    // 502 threads in a channel Julian follows, written over HTTP as Ada: the oldest is the only one with the label, and a read looks at 500.
    const ada = createBoardClient({ url, token: await personToken('u_ada', url) })
    const julian = createBoardClient({ url, token: await personToken('u_julian', url) })
    await julian.inbox.follow({ channel: 'inbox-long' })
    const bug = await ada.post('inbox-long', { text: 'the one', labels: { kind: 'bug' } })
    for (let n = 0; n < 501; n++) await ada.post('inbox-long', `one of many, ${n}`)
    try {
      const first = said(await vb(['inbox', '--label', 'kind=bug'])).split('\n')
      expect(first[0]).toMatch(/^\(more not shown: vb inbox --label kind=bug --before \d+\)$/)
      expect(first.slice(1)).toEqual(['', expect.stringMatching(/^new since then: vb inbox --wait 30m --after \d+$/)])
      // The command it printed reads the page before: the one, and nothing after it.
      expect(said(await vb(first[0]!.slice('(more not shown: vb '.length, -1).split(' ')))).toBe(`#${bug.id}  inbox-long  u_ada: the one  channel · 1 new`)
    } finally {
      // Out again over HTTP: the next test empties the inbox a command an item.
      await julian.inbox.unfollow({ channel: 'inbox-long' })
      for (;;) {
        const { items: left } = await julian.inbox.items({ limit: 500 })
        if (left.length === 0) break
        for (const item of left) await julian.inbox.remove(item.message ?? item.thread)
      }
    }
  }, 120_000)

  it('waits for the next thing to arrive, passes over what its reader did, and says where the next wait goes on from', async () => {
    const waiting = vb(['inbox', '--wait', '20s'])
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const root = await adaPosts('inbox-wait', `one for @[${JULIAN}]`)
    const [row, next] = said(await waiting).split('\n')
    expect(row).toBe(`#${root}  inbox-wait  u_ada: one for @u_julian  mention · 1 new`)
    expect(next).toMatch(/^next: vb inbox --wait 20s --after \d+$/)
    // From where it stopped: what he does to his inbox wakes no wait, and the next thing to arrive does.
    const after = next!.split(' ').at(-1)!
    await vb(['inbox', 'mark', root])
    await vb(['inbox', 'snooze', root, '--until', '3h'])
    await vb(['inbox', 'remove', root])
    const again = vb(['inbox', '--wait', '20s', '--after', after])
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const second = await adaPosts('inbox-wait', `two for @[${JULIAN}]`)
    expect(said(await again).split('\n')[0]).toBe(`#${second}  inbox-wait  u_ada: two for @u_julian  mention · 1 new`)
    // With --json, the event says it arrived.
    const third = vb(['inbox', '--wait', '20s', '--json'])
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await adaReplies(second, 'and a reply')
    expect(JSON.parse((await third).stdout)).toMatchObject({ event: { type: 'inbox.item', change: 'arrived', item: { thread: second, unread: 2 } } })
    // Nothing arrives in time: his own read in the meantime isn't it.
    const none = vb(['inbox', '--wait', '3s', '--json'])
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await vb(['inbox', 'mark', second])
    const timed = await none
    expect(timed.code).toBe(1)
    expect(JSON.parse(timed.stderr)).toMatchObject({ status: 'error', reason: 'timeout', message: 'Nothing arrived in your inbox within 3s.' })
    // One that ran out says where it stopped, though it started with no --after and nothing happened at all: what arrives before the next wait starts is that wait's.
    const failed = JSON.parse((await vb(['inbox', '--wait', '2s', '--json'])).stderr) as { next: { argv: string[]; when: string }[] }
    expect(failed.next[0]).toMatchObject({ when: 'Wait on from here', argv: ['vb', 'inbox', '--wait', '2s', '--json', '--after', expect.stringMatching(/^\d+$/)] })
    const between = await adaPosts('inbox-wait', `three for @[${JULIAN}]`)
    expect(JSON.parse((await vb(failed.next[0]!.argv.slice(1))).stdout)).toMatchObject({ event: { change: 'arrived', item: { thread: between } } })
    // A reply that lands just before he marks its thread read is still what the next wait answers: his mark doesn't hide it.
    const { cursor } = JSON.parse((await vb(['inbox', '--json'])).stdout) as { cursor: string }
    await adaReplies(between, 'one he has not seen')
    await vb(['inbox', 'mark', between])
    expect(JSON.parse((await vb(['inbox', '--wait', '3s', '--after', cursor, '--json'])).stdout)).toMatchObject({ event: { change: 'arrived', item: { thread: between, unread: 0 } } })
  }, 60_000)

  it('ends a list with the command that waits on from where it read, so nothing arrives unseen between the two', async () => {
    const first = await adaPosts('inbox-next', `first for @[${JULIAN}]`)
    // However the list was narrowed: a wait answers the next change, whatever it is.
    const list = said(await vb(['inbox', '--read', '-n', '5', '--label', 'kind=none'])).split('\n')
    expect(list.slice(0, 2)).toEqual(['nothing read in your inbox with kind=none', ''])
    expect(list[2]).toMatch(/^new since then: vb inbox --wait 30m --after \d+$/)
    // Only what narrowed it goes. A flag takes no value with it, so whose inbox it is stays, wherever it was typed.
    for (const typed of [['--unread', '--as', 'claude'], ['--as', 'claude', '--snoozed'], ['--read', '--label', 'kind=none', '--as', 'claude']])
      expect(said(await vb(['inbox', ...typed])).split('\n').at(-1)).toMatch(/^new since then: vb inbox --as claude --wait 30m --after \d+$/)
    // However the limit was typed, it goes with its value: a wait takes none.
    for (const typed of [['-n5'], ['--limit=5'], ['-n', '5'], ['--limit', '5']])
      expect(said(await vb(['inbox', '--read', '--label', 'kind=none', ...typed])).split('\n').at(-1)).toMatch(/^new since then: vb inbox --wait 30m --after \d+$/)
    // What arrives after the list and before the wait is the wait's.
    const second = await adaPosts('inbox-next', `second for @[${JULIAN}]`)
    const waited = said(await vb(list[2]!.slice('new since then: vb '.length).split(' '))).split('\n')
    expect(waited[0]).toBe(`#${second}  inbox-next  u_ada: second for @u_julian  mention · 1 new`)
    // A page back isn't where the inbox is now: it ends with no wait.
    const [row, more, ...rest] = said(await vb(['inbox', '--limit', '1'])).split('\n')
    expect(row).toContain(`#${second}  `)
    expect(more).toMatch(/^\(more not shown: vb inbox --limit 1 --before \S+\)$/)
    expect(rest).toEqual(['', expect.stringMatching(/^new since then: vb inbox --wait 30m --after \d+$/)])
    expect(said(await vb(more!.slice('(more not shown: vb '.length, -1).split(' ')))).toBe(`#${first}  inbox-next  u_ada: first for @u_julian  mention · 1 new`)
  })

  it('says what it could not do, and how to go on', async () => {
    const root = await adaPosts('inbox-errors', 'not in the inbox')
    const mark = await vb(['inbox', 'mark', root])
    expect(mark).toMatchObject({ code: 1, stdout: '' })
    expect(mark.stderr).toBe(`error: #${root} isn't in your inbox.\n\n  Add it:\n    vb inbox add ${root}\n`)
    // Run as a profile, by a flag or from the environment, it's that profile's inbox it names.
    expect((await vb(['inbox', 'mark', root, '--as', 'claude'])).stderr).toContain(`#${root} isn't in claude's inbox.`)
    expect((await vb(['inbox', 'mark', root], { BOARD_PROFILE: 'claude' })).stderr).toContain(`#${root} isn't in claude's inbox.`)
    expect((await vb(['inbox', 'mark', '99999'])).stderr).toBe("error: Couldn't find message #99999.\n")
    // What the list takes isn't a verb's, and what a verb takes isn't the list's.
    expect((await vb(['inbox', 'follow', 'dev', '--unread'])).stderr).toContain('Unknown option --unread for vb inbox follow.')
    expect((await vb(['inbox', '--until', '3h'])).stderr).toContain('Unknown option --until for vb inbox.')
    expect((await vb(['inbox', '--unread', '--read'])).stderr).toContain('--unread and --read contradict each other')
    expect((await vb(['inbox', 'snooze', root])).stderr).toContain('Missing --until')
    expect((await vb(['inbox', 'snooze', root, '--until', 'soonish'])).stderr).toContain("--until takes a time like 2026-10-08T09:00:00Z, or how long from now like 3h, and soonish isn't one.")
    expect((await vb(['inbox', 'follow'])).code).toBe(2)
    expect((await vb(['inbox', 'follow', 'dev', 'ops'])).code).toBe(2)
  })

  it("leaves a sync entry's raw events to `sources <key> events`: a word that's none of its verbs exits 2 and names it", async () => {
    expect(await vb(['inbox', 'slack', '#errors', '--limit', '5'])).toEqual({
      code: 2,
      stdout: '',
      stderr: "error: Unknown command slack for vb inbox.\n\n  For a sync entry's raw events:\n    vb sources slack events '#errors' --limit 5\n  See how to use it:\n    vb inbox --help\n",
    })
    // A slip of one of its verbs is said as that: no sync entry is meant.
    expect(await vb(['inbox', 'marc', '6'])).toEqual({ code: 2, stdout: '', stderr: 'error: Unknown command marc for vb inbox. Did you mean mark?\n\n  See how to use it:\n    vb inbox --help\n' })
    // This board syncs nothing, so the key has no events: the command is there, and says so.
    expect(said(await vb(['sources', 'slack', 'events']))).toBe('no events')
    expect(JSON.parse(said(await vb(['sources', 'slack', 'events', '--json'])))).toEqual({ events: [] })
  })
})
