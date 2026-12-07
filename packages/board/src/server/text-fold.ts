// A copy of Vercel's API's own text fold, which its search matches with; `test/text-fold-vectors.json` is shared with
// it byte for byte.

/**
 * Case-folds text the way the index's trigram analyzer does: one code point at
 * a time, then final sigma (ς) to σ, as the analyzer's `final_sigma` char
 * filter does. `toLowerCase()` maps U+0130 to `i` plus a combining dot, while
 * the engine maps it to a plain `i`.
 */
export function foldText(s: string): string {
  return Array.from(s, (c) => (c === 'İ' ? 'i' : c.toLowerCase()))
    .join('')
    .replaceAll('ς', 'σ')
}

export function matchesText(message: string, query: string): boolean {
  return foldText(message).includes(foldText(query))
}
