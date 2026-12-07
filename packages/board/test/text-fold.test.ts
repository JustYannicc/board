import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { foldText, matchesText } from '../src/server/text-fold.ts'

const VECTORS = new URL('./text-fold-vectors.json', import.meta.url)
// The same file sits beside every other implementation of the fold: change every copy and this hash together.
const TEXT_VECTORS_SHA256 = 'e73151d5f9c6431ba6495c8fc52ddff9c8140fbd257630b91ec0bcd50256cc3f'
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { fold: [string, string][]; match: [string, string, boolean][] }

describe("Vercel's text fold", () => {
  it.each(vectors.fold)('folds %j to %j', (input, expected) => {
    expect(foldText(input)).toBe(expected)
  })

  it.each(vectors.match)('matches %j by %j: %s', (message, query, expected) => {
    expect(matchesText(message, query)).toBe(expected)
  })

  it('holds the vectors every other implementation of the fold holds', () => {
    expect(createHash('sha256').update(readFileSync(VECTORS)).digest('hex')).toBe(TEXT_VECTORS_SHA256)
  })
})
