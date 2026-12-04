import { describe, expect, it } from 'vitest'
import { find, places } from '../src/inspect/app/places.ts'

// Going somewhere by name in the inspector: what's listed with nothing typed, and what a few typed
// letters find, in what order.

const CHANNELS = ['teams/web/deploys', 'general', 'ops/deploys', 'deploys', 'teams/web/bugs', 'redeploys', 'incidents']
/** What's found for what's typed, each as it's listed: a channel with its `#`, a view bare. */
const found = (typed: string) => find(places(CHANNELS), typed).map((place) => (place.kind === 'channel' ? `#${place.name}` : place.name))

describe('going somewhere by name', () => {
  it('lists the views, then every channel by name, with nothing typed', () => {
    expect(found('')).toEqual(['activity', 'tasks', 'settings', '#deploys', '#general', '#incidents', '#ops/deploys', '#redeploys', '#teams/web/bugs', '#teams/web/deploys'])
    expect(found('   ')).toEqual(found(''))
  })

  it('goes to the place a name is for', () => {
    const to = (name: string) => places(CHANNELS).find((place) => place.name === name)?.to
    expect(to('teams/web/deploys')).toBe('/c/teams/web/deploys')
    expect(to('activity')).toBe('/')
    expect(to('tasks')).toBe('/tasks')
    expect(to('settings')).toBe('/settings/access')
  })

  it('puts a name that starts with what was typed first, then a part that does, then a name that holds it', () => {
    expect(found('deploys')).toEqual(['#deploys', '#ops/deploys', '#teams/web/deploys', '#redeploys'])
  })

  it('finds a name by its letters in order, after every name that holds them together', () => {
    expect(found('twd')).toEqual(['#teams/web/deploys'])
    // Only `incidents` holds `ts` together. The rest have a `t`, then an `s` somewhere after it.
    expect(found('ts')).toEqual(['#incidents', 'tasks', 'settings', '#teams/web/bugs', '#teams/web/deploys'])
  })

  it('finds only the names that hold every word typed, whatever its case', () => {
    expect(found('web bugs')).toEqual(['#teams/web/bugs'])
    expect(found('Web DEP')).toEqual(['#teams/web/deploys'])
    expect(found('web general')).toEqual([])
  })

  it('finds a view like any channel', () => {
    expect(found('task')).toEqual(['tasks'])
    expect(found('zzz')).toEqual([])
  })
})
