import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FileCompletionProvider,
  findFileToken,
} from '../src/dsh/file-completion.js'
import type {
  WorkspaceDirectoryListing,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFilesLike,
} from '../src/dsh/services.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from '../src/ui/autocomplete.js'

const i18n = new I18n(en)

class FakeFiles implements WorkspaceFilesLike {
  readonly searches: WorkspaceFileSearchRequest[] = []
  readonly listings: string[] = []
  fail = false

  constructor(
    private readonly files: string[],
    private readonly directories: string[] = [],
  ) {}

  async search(
    _scope: unknown,
    request: WorkspaceFileSearchRequest,
  ): Promise<WorkspaceFileSearchResult> {
    if (this.fail) throw new Error('rg failed')
    this.searches.push(request)
    const query = request.query.toLocaleLowerCase()
    const matches = [...this.directories.map((path) => ({ path, type: 'directory' as const })), ...this.files.map((path) => ({ path, type: 'file' as const }))]
      .filter((entry) => entry.path.toLocaleLowerCase().includes(query))
      .filter((entry) => request.includeHidden || !entry.path.split('/').some((part) => part.startsWith('.')))
    return { matches, truncated: false, incomplete: false }
  }

  async list(_scope: unknown, path: string): Promise<WorkspaceDirectoryListing> {
    if (this.fail) throw new Error('listing failed')
    this.listings.push(path)
    const prefix = path === '' ? '' : `${path}/`
    const names = new Map<string, 'file' | 'directory'>()
    for (const file of this.files) {
      if (!file.startsWith(prefix)) continue
      const rest = file.slice(prefix.length)
      if (rest.includes('/')) {
        names.set(rest.slice(0, rest.indexOf('/')), 'directory')
      } else {
        names.set(rest, 'file')
      }
    }
    for (const directory of this.directories) {
      if (!directory.startsWith(prefix)) continue
      const rest = directory.slice(prefix.length)
      if (rest === '' || rest.includes('/')) continue
      names.set(rest, 'directory')
    }
    return {
      path,
      entries: [...names.entries()].map(([name, type]) => ({ name, type })),
      truncated: false,
    }
  }
}

function provider(files: WorkspaceFilesLike | undefined, out: { level: string; key: string }[] = []): FileCompletionProvider {
  return new FileCompletionProvider({
    ...(files === undefined ? {} : { files }),
    scope: { sessionId: 's', workspaceRoot: '/w' },
    i18n,
    onDiagnostic: (level, key) => out.push({ level, key }),
  })
}

test('lists the root and filters hidden entries by default', async () => {
  const files = new FakeFiles(['README.md', 'src/main.ts', '.env', '我的 文件.md'], ['src'])
  const completion = provider(files)
  const result = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.deepEqual(result?.items.map((item) => item.value).sort(), ['README.md', 'src/', '我的 文件.md'].sort())
  assert.deepEqual(files.listings, [''])

  assert.equal(completion.toggleHidden(), true)
  const hidden = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.ok(hidden?.items.some((item) => item.value === '.env'))
})

test('lists a directory after a trailing slash and searches deeper paths', async () => {
  const files = new FakeFiles(['src/main.ts', 'src/ui/app.ts', 'README.md'], ['src', 'src/ui'])
  const completion = provider(files)
  const listed = await completion.getSuggestions(['@src/'], 0, 5, { signal: new AbortController().signal })
  assert.equal(files.listings.at(-1), 'src')
  assert.deepEqual(listed?.items.map((item) => item.value).sort(), ['src/main.ts', 'src/ui/'])

  const searched = await completion.getSuggestions(['@src/ma'], 0, 7, { signal: new AbortController().signal })
  assert.equal(files.searches.at(-1)?.query, 'src/ma')
  assert.deepEqual(searched?.items.map((item) => item.value), ['src/main.ts'])
})

test('ranks basename prefixes and applies file or directory completions', async () => {
  const files = new FakeFiles(['src/main.ts', 'docs/main.md', 'README.md'], ['src'])
  const completion = provider(files)
  const result = await completion.getSuggestions(['please @ma'], 0, 10, { signal: new AbortController().signal })
  assert.deepEqual(result?.items.map((item) => item.value).slice(0, 2).sort(), ['docs/main.md', 'src/main.ts'])

  const file = completion.applyCompletion(['please @ma'], 0, 10, { value: 'src/main.ts', label: 'src/main.ts' }, '@ma')
  assert.equal(file.lines[0], 'please @src/main.ts')
  assert.equal(file.cursorCol, 'please @src/main.ts'.length)

  const directory = completion.applyCompletion(['@sr'], 0, 3, { value: 'src/', label: 'src/' }, '@sr')
  assert.equal(directory.lines[0], '@src/')
  assert.equal(directory.cursorCol, 5)
})

test('finds only an @ token at a token boundary and keeps spaces in the query', () => {
  assert.deepEqual(findFileToken('@src/main.ts', 12), { start: 0, query: 'src/main.ts' })
  assert.deepEqual(findFileToken('look @我的 文件', 11), { start: 5, query: '我的 文件' })
  assert.equal(findFileToken('user@example.com', 16), undefined)
  assert.equal(findFileToken('plain text', 10), undefined)
})

test('missing or failing services return null and diagnose once', async () => {
  const diagnostics: Array<{ level: string; key: string }> = []
  const missing = provider(undefined, diagnostics)
  assert.equal(await missing.getSuggestions(['@a'], 0, 2, { signal: new AbortController().signal }), null)
  assert.equal(await missing.getSuggestions(['@b'], 0, 2, { signal: new AbortController().signal }), null)
  assert.deepEqual(diagnostics, [{ level: 'warn', key: 'completion.file.unavailable' }])

  const failing = new FakeFiles([])
  failing.fail = true
  const errors: Array<{ level: string; key: string }> = []
  const broken = provider(failing, errors)
  assert.equal(await broken.getSuggestions(['@x'], 0, 2, { signal: new AbortController().signal }), null)
  assert.equal(errors[0]?.key, 'completion.file.failed')
})

test('returns the first batch quickly in a 200-file / 20-level repository', async () => {
  const files: string[] = []
  for (let index = 0; index < 200; index += 1) {
    const depth = index % 20
    const parts = Array.from({ length: depth }, (_, level) => `d${level}`)
    files.push([...parts, `file-${index}.ts`].join('/'))
  }
  const filesService = new FakeFiles(files)
  const completion = provider(filesService)
  const started = performance.now()
  const result = await completion.getSuggestions(['@file-1'], 0, 7, { signal: new AbortController().signal })
  const elapsed = performance.now() - started
  assert.ok(result !== null)
  assert.ok(result.items.length <= 8)
  assert.ok(elapsed < 200, `first batch took ${elapsed}ms`)
})

test('router prefers file completion for @ and slash commands otherwise', async () => {
  const files = new FakeFiles(['src/main.ts'], ['src'])
  const fileProvider = provider(files)
  const router = new TuiAutocompleteProvider(
    new SlashCommandProvider(() => [{ name: 'model', description: 'Model' }]),
    fileProvider,
  )
  const slash = await router.getSuggestions(['/mo'], 0, 3, { signal: new AbortController().signal })
  assert.deepEqual(slash?.items.map((item) => item.label), ['/model'])
  const file = await router.getSuggestions(['@src'], 0, 4, { signal: new AbortController().signal })
  assert.ok(file?.items.some((item) => item.value === 'src/'))
  const applied = router.applyCompletion(['@src'], 0, 4, { value: 'src/', label: 'src/' }, '@src')
  assert.equal(applied.lines[0], '@src/')
})
