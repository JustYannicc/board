import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

// The template's `inspector/` is the page of the board release it installs, as copied:
//   rm -rf inspector && cp -r node_modules/@vercel/board/inspector ./inspector
// A fork changes it freely. Here it stays the copy, so the page is changed in one place: board's package.

const root = join(import.meta.dirname, '..')

async function filesIn(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.sort().map(async (file) => [file.slice(dir.length + 1), await readFile(file, 'utf8')] as const)))
}

test("the page here is the installed release's, file for file", async () => {
  assert.deepEqual(await filesIn(join(root, 'inspector')), await filesIn(join(root, 'node_modules/@vercel/board/inspector')))
})

test('what the page imports is installed by name', async () => {
  const { dependencies } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  const imported = new Set<string>()
  for (const [name, source] of Object.entries(await filesIn(join(root, 'inspector')))) {
    if (!/\.tsx?$/.test(name)) continue
    for (const [, from] of source.matchAll(/from '([^'.][^']*)'/g)) imported.add(from!.startsWith('@') ? from!.split('/').slice(0, 2).join('/') : from!.split('/')[0]!)
  }
  for (const name of imported) assert.ok(name in dependencies, `${name} is imported by the page and missing from package.json`)
})
