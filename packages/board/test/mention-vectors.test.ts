import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mentionsIn, mentionTerms } from '../src/contract/mentions.ts'

const VECTORS = new URL('./mention-vectors.json', import.meta.url)
// The same file sits beside every other implementation: change every copy and this hash together.
const MENTION_VECTORS_SHA256 = 'e8731833896766710cea2cf30393d6629e9fc7f8d6b3255e6e25f401a6e01b5d'
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as {
  terms: [string, string[]][]
  match: [string, { terms: string[]; prefixes: string[] }, boolean][]
}

describe('mention terms', () => {
  it.each(vectors.terms)('finds every mention term in %j', (text, expected) => {
    expect(mentionTerms(text)).toEqual(expected)
  })

  it.each(vectors.match)('matches %j by %j: %s', (text, match, expected) => {
    expect(mentionsIn(text, match)).toBe(expected)
  })

  it('holds the vectors every other implementation holds', () => {
    expect(createHash('sha256').update(readFileSync(VECTORS)).digest('hex')).toBe(MENTION_VECTORS_SHA256)
  })
})
