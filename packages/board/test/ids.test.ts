import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { derivedId, digest, randomId, sha256, sha256Bytes } from '../src/client/ids.ts'

const node = (bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest())

afterEach(() => vi.unstubAllGlobals())

describe('ids on a page without WebCrypto, as one on plain http to another host is', () => {
  it('hashes in plain JavaScript exactly as SHA-256 does, at every padding boundary', () => {
    for (const length of [0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 31 + 7) & 255)
      expect(sha256Bytes(bytes), `${length} bytes`).toEqual(node(bytes))
    }
  })

  it('derives the same IDs and hashes, and still makes random ones, with no crypto.subtle or crypto.randomUUID', async () => {
    const before = { sha: await sha256('board-key'), id: await derivedId('a', 'b'), digest: await digest(new Uint8Array([1, 2, 3])) }
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => real.getRandomValues(bytes) })
    expect(await sha256('board-key')).toBe(before.sha)
    expect(await derivedId('a', 'b')).toBe(before.id)
    expect(await digest(new Uint8Array([1, 2, 3]))).toEqual(before.digest)
    const made = randomId()
    expect(made).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(randomId()).not.toBe(made)
  })
})
