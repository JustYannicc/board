import { describe, expect, it } from 'vitest'
import { DEEPEST, groupsOver, held, nest, type Group } from '../src/inspect/app/nest.ts'

// The sidebar's channels as the tree their paths make: which group each channel is under, what each
// group is called, and in what order.

/** A tree as the sidebar draws it, a line each, a step in for each group it's under. */
const drawn = (groups: Group[], depth = 0): string[] =>
  groups.flatMap((group) => [`${'  '.repeat(depth)}${group.label || 'channels'}`, ...group.channels.map((channel) => `${'  '.repeat(depth + 1)}#${channel}`), ...drawn(group.groups, depth + 1)])

describe("the sidebar's tree of channels", () => {
  it('puts a group under the group its path is under, called by what its path adds', () => {
    expect(drawn(nest(['teams/web/deploys', 'general', 'teams/all', 'teams/web/bugs', 'incidents', 'teams/api/bugs']))).toEqual([
      'channels',
      '  #general',
      '  #incidents',
      'teams',
      '  #teams/all',
      '  api',
      '    #teams/api/bugs',
      '  web',
      '    #teams/web/bugs',
      '    #teams/web/deploys',
    ])
  })

  it('says a group that holds only one other group as one with it', () => {
    expect(drawn(nest(['teams/web/deploys', 'teams/web/bugs', 'ops/alerts']))).toEqual(['ops', '  #ops/alerts', 'teams/web', '  #teams/web/bugs', '  #teams/web/deploys'])
    // Once something else is in `teams`, it's a level of its own.
    expect(drawn(nest(['teams/web/deploys', 'teams/all']))).toEqual(['teams', '  #teams/all', '  web', '    #teams/web/deploys'])
  })

  it('keeps a channel and a group of one name apart', () => {
    expect(drawn(nest(['web', 'web/deploys']))).toEqual(['channels', '  #web', 'web', '  #web/deploys'])
  })

  it('goes no deeper than it says, and leaves no channel out', () => {
    const parts = Array.from({ length: 40 }, (_, nth) => `p${nth}`)
    // A channel at every depth, so every part of the path would be a level of its own.
    const channels = parts.map((_, nth) => [...parts.slice(0, nth + 1), 'here'].join('/'))
    const tree = nest(channels)
    const depth = (groups: Group[]): number => (groups.length === 0 ? 0 : 1 + Math.max(...groups.map((group) => depth(group.groups))))
    expect(depth(tree)).toBe(DEEPEST)
    expect(tree.flatMap(held).sort()).toEqual([...channels].sort())
  })

  it('names the groups over a group, the nearest first', () => {
    expect(groupsOver('teams/web/deploys')).toEqual(['teams/web/deploys', 'teams/web', 'teams'])
    expect(groupsOver('')).toEqual([''])
  })
})
