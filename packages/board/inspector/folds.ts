import { useSyncExternalStore } from 'react'

// The groups of channels you folded in the sidebar, which no board knows: kept in this browser, for
// each board. A group is open until you fold it.

const key = (board: string) => `board.folded:${board}`
const listeners = new Set<() => void>()
/** What's folded on each board, as last read or written: one list a board, replaced on a change, so a render reads the same one until then. */
const lists = new Map<string, readonly string[]>()

function folded(board: string): readonly string[] {
  let list = lists.get(board)
  if (!list) {
    list = []
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(key(board)) ?? 'null')
      if (Array.isArray(kept)) list = kept.filter((one): one is string => typeof one === 'string')
    } catch {}
    lists.set(board, list)
  }
  return list
}

/** Folds the groups at `paths` on `board`, or with `on` false, opens them. */
export function fold(board: string, paths: readonly string[], on: boolean) {
  const rest = folded(board).filter((one) => !paths.includes(one))
  const next = on ? [...rest, ...paths] : rest
  lists.set(board, next)
  try {
    localStorage.setItem(key(board), JSON.stringify(next))
  } catch {}
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The groups folded on `board`, by path. */
export function useFolded(board: string): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    () => folded(board),
    () => folded(board),
  )
}
