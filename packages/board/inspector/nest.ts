// A board's channels as the tree their paths make.
//
// A channel's path says where it is: `teams/web/deploys` is `deploys`, in `web`, in `teams`. Listed
// flat, each group of channels is a section under its whole path, and nothing says that `teams/web`
// is inside `teams`: on a board whose paths go a few deep, that reads as unrelated sections that
// happen to start alike. So the groups nest: each is under the one its path is under, and is called
// by what its path adds to that one's.

/** A group of channels: its path, what it's called under the group it's in, the channels right under it, and the groups under it. */
export type Group = { path: string; label: string; channels: string[]; groups: Group[] }

/** What a channel's path starts with: everything before its last `/`, or nothing. */
export const groupOf = (channel: string) => channel.slice(0, Math.max(0, channel.lastIndexOf('/')))

/**
 * How many groups deep the tree goes. A path is whatever was typed: one with a thousand parts is a
 * path all the same, and a level for each part would be a tree as deep as someone chose to make it,
 * which whatever draws it has to survive. Past this many, a group stays at the last level: it's
 * under the group its first `DEEPEST - 1` parts name, and is called by all the rest of its path.
 * Nothing is left out.
 */
export const DEEPEST = 8

/**
 * A group and the groups it's drawn under, by their paths: itself first, then each one over it, up
 * to the top. What has to be open for it to be in sight. The channels under nothing are a group
 * under none.
 */
export function groupsOver(path: string): string[] {
  if (path === '') return ['']
  const parts = path.split('/')
  const levels = Math.min(parts.length, DEEPEST)
  return [path, ...Array.from({ length: levels - 1 }, (_, nth) => parts.slice(0, levels - 1 - nth).join('/'))]
}

/**
 * The channels as a tree, from their paths: the channels under nothing first, as the group with no
 * path, then every group there is at the top, by name.
 *
 * A group is there for each part of a path that has channels right under it, or more than one group.
 * One that has neither, only the one group under it, isn't a level of its own: it's said with the
 * one under it, as `teams/web` where nothing is in `teams` but `web`. Channels and groups are in the
 * order of their names. The tree is `DEEPEST` groups deep at most, whatever the paths are.
 */
export function nest(channels: readonly string[]): Group[] {
  const at = new Map<string, Group>()
  const top: Group[] = []
  /** The group at a path, made with each group it's under, from the top down, and no deeper than the tree goes. */
  const groupAt = (path: string): Group => {
    const held = at.get(path)
    if (held) return held
    if (path === '') {
      const loose: Group = { path, label: '', channels: [], groups: [] }
      at.set(path, loose)
      return loose
    }
    const parts = path.split('/')
    const levels = Math.min(parts.length, DEEPEST)
    let under = top
    let group: Group | undefined
    for (let level = 1; level <= levels; level++) {
      // The last level is the group itself: with a path deeper than the tree goes, it's called by what's left of the path.
      const here = level === levels ? path : parts.slice(0, level).join('/')
      let made = at.get(here)
      if (!made) {
        made = { path: here, label: level === levels ? parts.slice(level - 1).join('/') : parts[level - 1]!, channels: [], groups: [] }
        at.set(here, made)
        under.push(made)
      }
      under = made.groups
      group = made
    }
    return group!
  }
  const byName = (a: string, b: string) => a.localeCompare(b)
  for (const channel of [...channels].sort(byName)) groupAt(groupOf(channel)).channels.push(channel)
  /** A group with what's under it in order, and with any group that holds nothing but one other said as one with it. */
  const tidy = (group: Group): Group => {
    const groups = group.groups.map(tidy).sort((a, b) => byName(a.path, b.path))
    const only = group.channels.length === 0 && groups.length === 1 ? groups[0]! : null
    return only ? { ...only, label: `${group.label}/${only.label}` } : { ...group, groups }
  }
  const loose = at.get('')
  return [...(loose ? [loose] : []), ...top.map(tidy).sort((a, b) => byName(a.path, b.path))]
}

/** Every channel a group holds, the ones in the groups under it too. */
export const held = (group: Group): string[] => [...group.channels, ...group.groups.flatMap(held)]
