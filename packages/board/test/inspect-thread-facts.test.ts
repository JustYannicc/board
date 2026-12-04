import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const CSS = readFileSync(new URL('../inspector/style.css', import.meta.url), 'utf8')

/** The declarations of the one rule whose selector is `selector`. */
function declarations(selector: string): Record<string, string> {
  const text = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const at = text.indexOf(`${selector} {`)
  expect(at, `a rule for ${selector}`).toBeGreaterThanOrEqual(0)
  const body = text.slice(text.indexOf('{', at) + 1, text.indexOf('}', at))
  return Object.fromEntries(
    body
      .split(';')
      .map((part) => part.split(':').map((side) => side.trim()))
      .filter(([name, value]) => name && value)
      .map(([name, value]) => [name!, value!]),
  )
}

describe("a thread's facts", () => {
  it('take at most a third of the screen and scroll on their own, so many schedules leave its messages in reach', () => {
    expect(declarations('.thread-facts')).toMatchObject({ 'max-height': '33vh', 'overflow-y': 'auto' })
  })

  it('show each schedule on one line, cut with an ellipsis, with its cancel button kept', () => {
    expect(declarations('.thread-facts .later-text')).toMatchObject({ 'white-space': 'nowrap', 'text-overflow': 'ellipsis', overflow: 'hidden', 'min-width': '0' })
    expect(declarations('.thread-facts .later .clear')).toMatchObject({ 'flex-shrink': '0' })
  })
})
