import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelView, Me } from '../src/api/routes.ts'
import type { State } from '../src/inspect/app/store.ts'

// Folding groups of channels in the inspector's sidebar, rendered as the page renders it, with the
// browser's storage faked: what a folded group hides and says, and that a fold stays in this
// browser, for each board.

const storage = new Map<string, string>()
const ONE = 'https://one.example/api/board'
const TWO = 'https://two.example/api/board'

/** The page as a fresh load finds it: nothing kept in memory, only what the browser stored. */
async function load() {
  vi.resetModules()
  // As much of a browser as the page asks for when it loads: nothing in it, and nothing that happens.
  vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('location', { origin: 'http://localhost:4747', host: 'localhost:4747', pathname: '/', search: '' })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  })
  const [{ Sidebar }, { fold }, { initialState }] = await Promise.all([import('../src/inspect/app/sidebar.tsx'), import('../src/inspect/app/folds.ts'), import('../src/inspect/app/store.ts')])
  const me = { actor: 'local:user:ada', principal: 'local:user:ada', kind: 'person', handle: 'ada', name: 'Ada', avatar: null, profile: null, expiresAt: null, can: {} } as Me
  const paths = ['general', 'teams/all', 'teams/web/bugs', 'teams/web/deploys', 'ops/alerts']
  /**
   * The sidebar's lines, top to bottom, a step in for each group a line is under: a group by its
   * name, then what it says at its end (how many channels, or `new`), and a channel with its `#`.
   * `channels` are the board's, each with where its feed ends when the board keeps that.
   */
  const sidebar = (url: string, channels: ChannelView[] = paths.map((path) => ({ path }) as ChannelView)) => {
    const state: State = { ...initialState, me, discovery: { url } as State['discovery'], channels: Object.fromEntries(channels.map((channel) => [channel.path, channel])) }
    const html = renderToStaticMarkup(<Sidebar state={state} current={{ view: 'activity' }} onCollapse={() => {}} onJump={() => {}} />)
    const scroll = html.slice(html.indexOf('sidebar-scroll'), html.indexOf('sidebar-foot'))
    const lines: string[] = []
    let depth = -1
    for (const [, tag, group, channel, count, dot] of scroll.matchAll(/<(\/?)section|<h2>.*?<span class="name">([^<]+)|<span class="name">(#[^<]+)|<span class="count">(\d+)<\/span>(?=.*?<\/h2>)|(<i class="dot">)(?=<\/i>(?:<button[^>]*>.*?<\/button>)?<\/h2>)/g)) {
      if (tag !== undefined && group === undefined && channel === undefined && count === undefined && dot === undefined) depth += tag === '/' ? -1 : 1
      else if (group !== undefined) lines.push(`${'  '.repeat(depth)}${group}`)
      else if (channel !== undefined) lines.push(`${'  '.repeat(depth + 1)}${channel}`)
      else if (count !== undefined && !lines.at(-1)!.trim().startsWith('#')) lines[lines.length - 1] += ` ${count}`
      else if (dot !== undefined) lines[lines.length - 1] += ' new'
    }
    return lines
  }
  return { sidebar, fold }
}

beforeEach(() => storage.clear())

describe('folding groups of channels', () => {
  it('lists every channel under its group until you fold one', async () => {
    const { sidebar } = await load()
    expect(sidebar(ONE)).toEqual(['channels', '  #general', 'ops', '  #alerts', 'teams', '  #all', '  web', '    #bugs', '    #deploys'])
  })

  it('hides what a folded group holds, the groups under it too, and says how many channels that is', async () => {
    const { sidebar, fold } = await load()
    fold(ONE, ['teams'], true)
    expect(sidebar(ONE)).toEqual(['channels', '  #general', 'ops', '  #alerts', 'teams 3'])
  })

  it('folds a group under another alone', async () => {
    const { sidebar, fold } = await load()
    fold(ONE, ['teams/web'], true)
    expect(sidebar(ONE)).toEqual(['channels', '  #general', 'ops', '  #alerts', 'teams', '  #all', '  web 2'])
  })

  it('lists them again once the group is opened', async () => {
    const { sidebar, fold } = await load()
    fold(ONE, ['teams', 'ops'], true)
    fold(ONE, ['teams'], false)
    expect(sidebar(ONE)).toEqual(['channels', '  #general', 'ops 1', 'teams', '  #all', '  web', '    #bugs', '    #deploys'])
  })

  it('says on a folded group that a channel under it has something new', async () => {
    const { sidebar, fold } = await load()
    // What an earlier visit left in this browser: how far each channel was read.
    storage.set(`board.seen:${ONE}`, JSON.stringify({ 'teams/web/bugs': 4, 'ops/alerts': 9 }))
    const channels = [{ path: 'teams/web/bugs', lastIndex: 7 }, { path: 'teams/all' }, { path: 'ops/alerts', lastIndex: 9 }] as ChannelView[]
    fold(ONE, ['teams', 'ops'], true)
    expect(sidebar(ONE, channels)).toEqual(['channels', 'ops 1', 'teams new'])
  })

  it('keeps what you folded across a reload, and each board’s apart', async () => {
    const first = await load()
    first.fold(ONE, ['teams'], true)
    first.fold(TWO, ['ops'], true)
    const { sidebar } = await load()
    expect(sidebar(ONE)).toEqual(['channels', '  #general', 'ops', '  #alerts', 'teams 3'])
    expect(sidebar(TWO)).toEqual(['channels', '  #general', 'ops 1', 'teams', '  #all', '  web', '    #bugs', '    #deploys'])
  })
})
