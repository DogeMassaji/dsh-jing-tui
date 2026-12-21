import assert from 'node:assert/strict'
import test from 'node:test'
import { FileCompletionProvider } from '../src/ui/file-completion.js'
import { findFileToken } from '../src/core/completion/completion.js'
import type {
  WorkspaceDirectoryListing,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFilesLike,
} from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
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

  async search(_scope: unknown, request: WorkspaceFileSearchRequest): Promise<WorkspaceFileSearchResult> {
    if (this.fail) throw new Error('rg failed')
    // Match the host service: a blank query is a bad request.
    if (request.query.trim() === '') throw new Error('query must not be blank')
    this.searches.push(request)
    const query = request.query.toLocaleLowerCase()
    const matches = [
      ...this.directories.map((path) => ({ path, type: 'directory' as const })),
      ...this.files.map((path) => ({ path, type: 'file' as const })),
    ]
      .filter((entry) => entry.path.toLocaleLowerCase().includes(query))
      .filter((entry) => request.includeHidden || !entry.path.split('/').some((part) => part.startsWith('.')))
      .filter((entry) => !request.respectGitignore || !entry.path.startsWith('ignored/'))
    return { matches, truncated: false, incomplete: false }
  }

  async list(scope: unknown, path: string): Promise<WorkspaceDirectoryListing> {
    if (this.fail) throw new Error('listing failed')
    // Match the host service: an empty listing path is a bad request.
    if (path === '') throw new Error('path is required')
    this.listings.push(path)
    // The top level is addressed by the absolute workspace root.
    const root = (scope as { workspaceRoot: string }).workspaceRoot
    const dir = path === root ? '' : path
    const prefix = dir === '' ? '' : `${dir}/`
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
      path: dir,
      entries: [...names.entries()].map(([name, type]) => ({ name, type })),
      truncated: false,
    }
  }
}

function provider(
  files: WorkspaceFilesLike | undefined,
  out: { level: string; key: string }[] = [],
): FileCompletionProvider {
  return new FileCompletionProvider({
    ...(files === undefined ? {} : { files }),
    scope: { sessionId: 's', workspaceRoot: '/w' },
    i18n,
    onDiagnostic: (level, key) => out.push({ level, key }),
  })
}

test('lists the root and filters hidden entries by default', async () => {
  const files = new FakeFiles(
    ['README.md', 'src/main.ts', '.env', 'ignored/secret.ts', '我的 文件.md'],
    ['src', 'ignored'],
  )
  const completion = provider(files)
  const result = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.deepEqual(
    result?.items.map((item) => item.value).sort(),
    ['README.md', 'ignored/', 'src/', '我的 文件.md'].sort(),
  )
  assert.deepEqual(files.listings, ['/w'])

  const ignoredBefore = await completion.getSuggestions(['@secret'], 0, 7, { signal: new AbortController().signal })
  assert.equal(ignoredBefore, null)

  assert.equal(completion.toggleHidden(), true)
  const hidden = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.ok(hidden?.items.some((item) => item.value === '.env'))
  const ignored = await completion.getSuggestions(['@secret'], 0, 7, { signal: new AbortController().signal })
  assert.deepEqual(
    ignored?.items.map((item) => item.value),
    ['ignored/secret.ts'],
  )
})

test('lists the top level with the absolute workspace root', async () => {
  const paths: string[] = []
  const files: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async (scope, path) => {
      // The host service rejects an empty path; the root is the absolute cwd.
      if (path === '') throw new Error('path is required')
      if (path !== scope.workspaceRoot) throw new Error(`unexpected path: ${path}`)
      paths.push(path)
      return { path: '', entries: [{ name: 'README.md', type: 'file' }], truncated: false }
    },
  }
  const completion = provider(files)
  const result = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.deepEqual(paths, ['/w'])
  assert.deepEqual(
    result?.items.map((item) => item.value),
    ['README.md'],
  )
})

test('lists a directory after a trailing slash and searches deeper paths', async () => {
  const files = new FakeFiles(['src/main.ts', 'src/ui/app.ts', 'README.md'], ['src', 'src/ui'])
  const completion = provider(files)
  const listed = await completion.getSuggestions(['@src/'], 0, 5, { signal: new AbortController().signal })
  assert.equal(files.listings.at(-1), 'src')
  assert.deepEqual(listed?.items.map((item) => item.value).sort(), ['src/main.ts', 'src/ui/'])

  const searched = await completion.getSuggestions(['@src/ma'], 0, 7, { signal: new AbortController().signal })
  assert.equal(files.searches.at(-1)?.query, 'src/ma')
  assert.deepEqual(
    searched?.items.map((item) => item.value),
    ['src/main.ts'],
  )
})

test('ranks basename prefixes and applies file or directory completions', async () => {
  const files = new FakeFiles(['src/main.ts', 'docs/main.md', 'README.md'], ['src'])
  const completion = provider(files)
  const result = await completion.getSuggestions(['please @ma'], 0, 10, { signal: new AbortController().signal })
  assert.deepEqual(
    result?.items
      .map((item) => item.value)
      .slice(0, 2)
      .sort(),
    ['docs/main.md', 'src/main.ts'],
  )

  const file = completion.applyCompletion(['please @ma'], 0, 10, { value: 'src/main.ts', label: 'src/main.ts' }, '@ma')
  assert.equal(file.lines[0], 'please @src/main.ts ')
  assert.equal(file.cursorCol, 'please @src/main.ts '.length)

  // A space already after the cursor is not doubled.
  const spacedAfter = completion.applyCompletion(['@ma next'], 0, 3, { value: 'src/main.ts', label: 'src/main.ts' })
  assert.equal(spacedAfter.lines[0], '@src/main.ts next')

  const directory = completion.applyCompletion(['@sr'], 0, 3, { value: 'src/', label: 'src/' }, '@sr')
  assert.equal(directory.lines[0], '@src/')
  assert.equal(directory.cursorCol, 5)

  // Editing an existing token prefix keeps everything after the cursor.
  const midToken = completion.applyCompletion(['@plarename abc'], 0, 4, { value: 'plan', label: 'plan' }, '@pla')
  assert.equal(midToken.lines[0], '@plan rename abc')
  assert.equal(midToken.cursorCol, 6)
  const midProse = completion.applyCompletion(
    ['look @sr tail'],
    0,
    8,
    { value: 'src/main.ts', label: 'src/main.ts' },
    '@sr',
  )
  assert.equal(midProse.lines[0], 'look @src/main.ts tail')
})

test('finds only an @ token at a token boundary and keeps spaces in the query', () => {
  assert.deepEqual(findFileToken('@src/main.ts', 12), { start: 0, query: 'src/main.ts' })
  assert.deepEqual(findFileToken('look @我的 文件', 11), { start: 5, query: '我的 文件' })
  assert.deepEqual(findFileToken('(@src', 5), { start: 1, query: 'src' })
  assert.deepEqual(findFileToken('（@src', 6), { start: 1, query: 'src' })
  assert.equal(findFileToken('@src and mail@host', 18), undefined)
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

test('a whitespace-only @ token closes completion without a diagnostic', async () => {
  const diagnostics: Array<{ level: string; key: string }> = []
  const files = new FakeFiles(['README.md'])
  const completion = provider(files, diagnostics)
  const signal = new AbortController().signal

  assert.equal(await completion.getSuggestions(['@ '], 0, 2, { signal }), null)
  assert.equal(await completion.getSuggestions(['@   '], 0, 4, { signal }), null)
  assert.deepEqual(diagnostics, [])
  assert.deepEqual(files.searches, [], 'a blank query never reaches the search service')
})

test('picks up a workspace file service that arrives after construction', async () => {
  const diagnostics: Array<{ level: string; key: string }> = []
  let files: WorkspaceFilesLike | undefined
  const completion = new FileCompletionProvider({
    files: () => files,
    scope: { sessionId: 's', workspaceRoot: '/w' },
    i18n,
    onDiagnostic: (level, key) => diagnostics.push({ level, key }),
  })
  const signal = new AbortController().signal

  assert.equal(await completion.getSuggestions(['@app'], 0, 4, { signal }), null)
  assert.deepEqual(diagnostics, [{ level: 'warn', key: 'completion.file.unavailable' }])

  // The DSH service finishes its async init after the App was constructed.
  files = new FakeFiles(['app.ts'])
  const result = await completion.getSuggestions(['@app'], 0, 4, { signal })
  assert.deepEqual(
    result?.items.map((item) => item.value),
    ['app.ts'],
  )
})

test('lists every directory entry, not only the visible rows', async () => {
  const names = Array.from({ length: 20 }, (_, index) => `file-${index}.ts`)
  const completion = provider(new FakeFiles(names))
  const result = await completion.getSuggestions(['@'], 0, 1, { signal: new AbortController().signal })
  assert.equal(result?.items.length, 20)
})

test('returns every match quickly in a 200-file / 20-level repository', async () => {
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
  assert.ok(result.items.length > 8, 'matches beyond the visible rows are returned')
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
  assert.deepEqual(
    slash?.items.map((item) => item.label),
    ['/model'],
  )
  const file = await router.getSuggestions(['@src'], 0, 4, { signal: new AbortController().signal })
  assert.ok(file?.items.some((item) => item.value === 'src/'))
  const applied = router.applyCompletion(['@src'], 0, 4, { value: 'src/', label: 'src/' }, '@src')
  assert.equal(applied.lines[0], '@src/')
  assert.equal(router.shouldTriggerFileCompletion(['@src'], 0, 4), true)
  assert.equal(router.shouldTriggerFileCompletion(['plain text'], 0, 10), false)
})

test('inserts Chinese, space and emoji paths as visible text and continues after directories', async () => {
  const files = new FakeFiles(['我的 文件.md', 'emoji-🚀.ts', 'src/main.ts'], ['src'])
  const completion = provider(files)
  const spaced = completion.applyCompletion(['@我的 文'], 0, 5, { value: '我的 文件.md', label: '我的 文件.md' })
  assert.equal(spaced.lines[0], '@"我的 文件.md" ')
  assert.equal(spaced.cursorCol, '@"我的 文件.md" '.length)

  const emoji = completion.applyCompletion(['@emoji'], 0, 6, { value: 'emoji-🚀.ts', label: 'emoji-🚀.ts' })
  assert.equal(emoji.lines[0], '@emoji-🚀.ts ')

  const spacedDirectory = completion.applyCompletion(['@my'], 0, 3, { value: 'my dir/', label: 'my dir/' })
  assert.equal(spacedDirectory.lines[0], '@"my dir/')

  const directory = completion.applyCompletion(['@src'], 0, 4, { value: 'src/', label: 'src/' })
  const next = await completion.getSuggestions([directory.lines[0] ?? ''], 0, directory.cursorCol, {
    signal: new AbortController().signal,
  })
  assert.equal(files.listings.at(-1), 'src')
  assert.deepEqual(
    next?.items.map((item) => item.value),
    ['src/main.ts'],
  )
})

test('a late result from the previous scope is dropped and cannot poison the new scope cache', async () => {
  let resolveA: ((value: WorkspaceFileSearchResult) => void) | undefined
  let resolveB: ((value: WorkspaceFileSearchResult) => void) | undefined
  const seenScopes: string[] = []
  const files: WorkspaceFilesLike = {
    search: (scope) => {
      seenScopes.push(scope.workspaceRoot)
      return new Promise<WorkspaceFileSearchResult>((resolve) => {
        if (scope.workspaceRoot === '/a') resolveA = resolve
        else resolveB = resolve
      })
    },
    list: async () => ({ path: '', entries: [], truncated: false }),
  }
  const completion = new FileCompletionProvider({
    files,
    scope: { sessionId: 'a', workspaceRoot: '/a' },
    i18n,
  })
  const signal = new AbortController().signal
  const pendingA = completion.getSuggestions(['@src'], 0, 4, { signal })
  completion.setScope({ sessionId: 'b', workspaceRoot: '/b' })
  const pendingB = completion.getSuggestions(['@src'], 0, 4, { signal })
  resolveB?.({
    matches: [{ path: 'from-b.ts', type: 'file' }],
    truncated: false,
    incomplete: false,
  })
  const resultB = await pendingB
  assert.deepEqual(
    resultB?.items.map((item) => item.value),
    ['from-b.ts'],
  )
  resolveA?.({
    matches: [{ path: 'from-a.ts', type: 'file' }],
    truncated: false,
    incomplete: false,
  })
  assert.equal(await pendingA, null, 'the stale A request is ignored after the scope switch')
  const cachedB = await completion.getSuggestions(['@src'], 0, 4, { signal })
  assert.deepEqual(
    cachedB?.items.map((item) => item.value),
    ['from-b.ts'],
    'B cache still holds B results',
  )
  assert.deepEqual(seenScopes, ['/a', '/b'])
})
