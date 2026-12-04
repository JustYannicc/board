import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'tsdown'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { canonicalEmoji as pageCanonical, displayEmoji as pageShown, EMOJI_TABLE as PAGE_TABLE } from '../inspector/emoji.ts'
import { mentionsMe as pageMentionsMe, replaceMentions as pageReplaces } from '../inspector/mentions.ts'
import { canonicalEmoji, displayEmoji } from '../src/contract/emoji.ts'
import { EMOJI_TABLE } from '../src/contract/emoji-table.ts'
import { mentionsMe, replaceMentions } from '../src/contract/mentions.ts'

// The inspector's page is source people copy into an app of theirs (`inspector/`, shipped in the
// package). So it's an app's own code: what it imports, an app can; and a copy of it, outside this
// package, builds and typechecks against the package as npm installs it.

const root = join(import.meta.dirname, '..')
const source = join(root, 'inspector')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { name: string; exports: Record<string, unknown>; devDependencies: Record<string, string> }
/** What the tsconfig says a module's name is here: its comments are lines of their own. */
const { paths } = (JSON.parse((await readFile(join(root, 'tsconfig.json'), 'utf8')).replace(/^\s*\/\/.*$/gm, '')) as { compilerOptions: { paths: Record<string, string[]> } }).compilerOptions

/** Every module a file of the page imports, by the file that does. */
async function imports(): Promise<{ file: string; from: string }[]> {
  const found: { file: string; from: string }[] = []
  for (const file of await readdir(source, { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue
    const text = await readFile(join(source, file), 'utf8')
    for (const match of text.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm))
      found.push({ file, from: (match[1] ?? match[2] ?? match[3])! })
  }
  return found
}

/** The package a bare import names: `@ui-sdk/react/menu` is `@ui-sdk/react`'s. */
const packageOf = (from: string) => from.split('/').slice(0, from.startsWith('@') ? 2 : 1).join('/')

describe("the inspector's source", () => {
  it('imports its own files, and board only by entry points the package exports, which here are this source', async () => {
    const all = await imports()
    expect(all.length).toBeGreaterThan(50)
    // A relative import stays in the folder: nothing reaches into the package's source.
    expect(all.filter(({ file, from }) => from.startsWith('.') && join(dirname(file), from).startsWith('..'))).toEqual([])
    // And board is imported as an app imports it: by a name `exports` has.
    const boards = [...new Set(all.map(({ from }) => from).filter((from) => packageOf(from) === manifest.name))].sort()
    expect(boards).toContain(manifest.name)
    for (const from of boards) {
      expect(manifest.exports, from).toHaveProperty([from === manifest.name ? '.' : `.${from.slice(manifest.name.length)}`])
      // In this checkout each is the source, not the built files: the page and the board a test runs it on are one copy.
      expect(paths, from).toHaveProperty([from])
      expect(paths[from]![0], from).toMatch(/^\.\/src\//)
    }
  })

  it('says in its README what to install: every package it imports, and the beta it is built with by its version', async () => {
    const packages = [...new Set((await imports()).map(({ from }) => from).filter((from) => !from.startsWith('.')).map(packageOf))]
    const readme = await readFile(join(source, 'README.md'), 'utf8')
    const install = readme.split('\n').find((line) => line.startsWith('npm i '))
    expect(install, 'one `npm i` line').toBeDefined()
    const named = install!.split(' ').slice(2)
    const pinned = (name: string) => (/^\d/.test(manifest.devDependencies[name] ?? '') && manifest.devDependencies[name]!.includes('-') ? `${name}@${manifest.devDependencies[name]}` : name)
    expect(named.sort()).toEqual(packages.map(pinned).sort())
  })
})

describe('a copy of the inspector, in an app outside this package', () => {
  let app: string

  // The app: the folder as copied, an entry of its own, and its `node_modules`, where
  // `@vercel/board` is this package as installed (its `exports`, its built files).
  beforeAll(async () => {
    app = await mkdtemp(join(tmpdir(), 'board-inspector-copy-'))
    await cp(source, join(app, 'inspector'), { recursive: true })
    const packages = [...new Set((await imports()).map(({ from }) => from).filter((from) => !from.startsWith('.')).map(packageOf))].filter((name) => name !== manifest.name)
    for (const name of [...packages, '@types/react', '@types/react-dom']) {
      await mkdir(dirname(join(app, 'node_modules', name)), { recursive: true })
      await symlink(await realpath(join(root, 'node_modules', name)), join(app, 'node_modules', name))
    }
    await mkdir(join(app, 'node_modules', '@vercel'), { recursive: true })
    await symlink(root, join(app, 'node_modules', manifest.name))
    await writeFile(
      join(app, 'main.tsx'),
      [
        "import { board } from '@vercel/board'",
        "import { createRoot } from 'react-dom/client'",
        "import { App } from './inspector/App.tsx'",
        '',
        "const team = board({ team: 'acme', fetch: (input, init) => fetch(input, { ...init, credentials: 'include' }) })",
        "createRoot(document.getElementById('root')!).render(<App team={team} base=\"/board\" />)",
      ].join('\n'),
    )
  }, 60_000)

  afterAll(async () => {
    await rm(app, { recursive: true, force: true })
  })

  it("builds for a browser on the package's own entry points, with nothing from Node or from the CLI's page", async () => {
    await build({
      config: false,
      cwd: app,
      entry: { app: join(app, 'main.tsx') },
      outDir: join(app, 'out'),
      platform: 'browser',
      format: 'esm',
      dts: false,
      clean: false,
      // Minified, so what's left is code: a comment that names a Node module is no import of one.
      minify: true,
      logLevel: 'silent',
      deps: { alwaysBundle: [/.*/], onlyBundle: false },
      define: { 'process.env.NODE_ENV': '"production"' },
    })
    const files = (await readdir(join(app, 'out'))).filter((name) => /\.m?js$/.test(name))
    const all = (await Promise.all(files.map((name) => readFile(join(app, 'out', name), 'utf8')))).join('\n')
    // It's the page: its handle is on Vercel's board, as the entry made it.
    expect(all).toContain('/v1/messageboard')
    expect(all).toContain('go to a channel')
    // And only that: no proxy of `vb inspect`'s to reach, and nothing a browser doesn't have.
    expect(all).not.toContain('x-inspect-token')
    expect(all).not.toMatch(/["'`]node:[\w/]+/)
    expect(all).not.toContain('jwtVerify')
  }, 120_000)

  it("typechecks on the package's published types, in a project set up as an app's is", async () => {
    await writeFile(
      join(app, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2023', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
          // What the README asks for: the page's files import each other by their `.ts` names.
          allowImportingTsExtensions: true,
        },
        include: ['main.tsx', 'inspector'],
      }),
    )
    const checked = await promisify(execFile)(join(root, 'node_modules/.bin/tsc'), ['-p', app]).then(
      () => '',
      (error: { stdout?: string; stderr?: string }) => `${error.stdout ?? ''}${error.stderr ?? ''}`,
    )
    expect(checked).toBe('')
  }, 120_000)
})

describe("the inspector's own helpers", () => {
  it("offer the reactions a board takes, under the board's names", () => {
    expect(PAGE_TABLE).toEqual(EMOJI_TABLE)
    for (const name of [...Object.keys(EMOJI_TABLE), ...Object.values(EMOJI_TABLE).flatMap((entry) => entry.aliases), 'ship', 'rotating_light', 'no_such_emoji']) {
      expect(pageCanonical(name), name).toBe(canonicalEmoji(name))
      expect(pageShown(name), name).toBe(displayEmoji(name))
    }
  })

  it('read mentions as a board does: exact ones and handles, never in code or in a block', () => {
    const me = { id: 'vercel:user:ada', handle: 'Ada' }
    const texts = [
      'hey @ada, look',
      'hey @[vercel:user:ada] and @[slack:T1:U2]',
      '@ADA: can you look? @julian/claude too',
      'mail ada@vercel.com, not a mention; nor is x@ada',
      'in code `@ada` and\n```\n@[vercel:user:ada]\n```\nnobody',
      '```json#note@1\n{"text":"@ada"}\n```\nand @julian',
      '@slack:U0456 joined, @ada.b did not, @ada. did',
      'none here',
    ]
    for (const text of texts) {
      expect(pageMentionsMe(text, me), text).toBe(mentionsMe(text, me))
      const written: string[] = []
      const theirs: string[] = []
      expect(
        pageReplaces(text, (mention, as) => (written.push(as), mention.kind === 'actor' ? `<${mention.actor}>` : null)),
        text,
      ).toBe(replaceMentions(text, (token, as) => (theirs.push(as), token.kind === 'actor' ? `<${token.actor}>` : null)))
      expect(written, text).toEqual(theirs)
    }
    // Some of them do mention her, so agreeing isn't both saying no.
    expect(texts.filter((text) => pageMentionsMe(text, me))).toHaveLength(4)
  })
})
