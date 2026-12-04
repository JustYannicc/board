/** A sync target, resolved: a platform channel to start a thread in, or a thread to join. */
export type SyncTarget = { target: string; kind: 'channel' | 'thread' }
