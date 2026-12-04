// Where you can go by name: the board's views, and every channel. What you type finds them.

/** Somewhere to go: a view of the board, or a channel, by the page's own path for it. */
export type Place = { key: string; kind: 'view' | 'channel'; name: string; to: string }

/** The board's views, in the order the sidebar has them. */
const VIEWS: Place[] = [
  { key: 'view:activity', kind: 'view', name: 'activity', to: '/' },
  { key: 'view:tasks', kind: 'view', name: 'tasks', to: '/tasks' },
  { key: 'view:settings', kind: 'view', name: 'settings', to: '/settings/access' },
]

/** Everywhere there is to go: the views, then the channels by name. */
export const places = (channels: readonly string[]): Place[] => [
  ...VIEWS,
  ...[...channels].sort((a, b) => a.localeCompare(b)).map((channel): Place => ({ key: `channel:${channel}`, kind: 'channel', name: channel, to: `/c/${channel}` })),
]

/** Whether a name has a word's letters in order: `twd` finds `teams/web/deploys`. */
const inOrder = (name: string, word: string) => {
  let found = 0
  for (const letter of name) if (letter === word[found]) found++
  return found === word.length
}

/**
 * How well a place answers what's typed, or 0 when it doesn't: every word typed has to be in its
 * name. A name that starts with a word comes before one where the word starts a part of it, that
 * before one that only holds it, and that before one that only has its letters in order.
 */
function score(place: Place, words: string[]): number {
  const name = place.name.toLowerCase()
  let total = 0
  for (const word of words) {
    const at = name.indexOf(word)
    const points = at === 0 ? 100 : at > 0 ? (/[\s/._:#@-]/.test(name[at - 1]!) ? 80 : 60) : inOrder(name, word) ? 10 : 0
    if (points === 0) return 0
    total += points
  }
  return total
}

/** The places that answer what's typed, the best first, and among equals as they're listed. With nothing typed, all of them. */
export function find(all: readonly Place[], typed: string): Place[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...all]
  return all
    .map((place, nth) => ({ place, nth, points: score(place, words) }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points || a.nth - b.nth)
    .map(({ place }) => place)
}
