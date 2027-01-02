import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { type PresentedBlockOptions, renderPresentedBlock, renderTodoBlock } from '../src/ui/transcript-extras-view.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const colorTheme = createTheme('256color')
const plainTheme = createTheme('256color', false)

function plain(lines: readonly string[]): string[] {
  return lines.map((line) => stripTerminalSequences(line))
}

function assertNoChrome(lines: readonly string[]): void {
  const joined = lines.join('\n')
  assert.doesNotMatch(joined, /\u001b\[48;/u, 'no background colour')
  assert.doesNotMatch(joined, /\u001b\[7m/u, 'no inverse video')
}

test('renders the todo header and all three status glyphs with semantic colours', () => {
  const todos = [
    { content: 'done task', status: 'completed' as const },
    { content: 'active task', status: 'in_progress' as const },
    { content: 'waiting task', status: 'pending' as const },
  ]
  const lines = renderTodoBlock({ todos, width: 80, i18n, theme: colorTheme, home: '/home/me' })
  assert.deepEqual(
    plain(lines).map((line) => line.trimEnd()),
    [' ▾ Todo · 1/3 done · ctrl+l', '  ✓ done task', '  ● active task', '  ○ waiting task'],
  )
  assert.ok(lines[0]?.includes(colorTheme.muted('▾')))
  assert.ok(lines[0]?.includes(colorTheme.bold(colorTheme.warning('Todo'))))
  assert.ok(lines[0]?.includes(colorTheme.muted('·')))
  assert.ok(lines[0]?.includes(colorTheme.muted('1/3 done')))
  assert.ok(lines[0]?.includes(colorTheme.muted('ctrl+l')))
  assert.ok(lines[1]?.includes(colorTheme.success('✓')))
  assert.ok(lines[1]?.includes(colorTheme.text('done task')))
  assert.ok(lines[2]?.includes(colorTheme.warning('●')))
  assert.ok(lines[2]?.includes(colorTheme.text('active task')))
  assert.ok(lines[3]?.includes(colorTheme.muted('○')))
  assert.ok(lines[3]?.includes(colorTheme.text('waiting task')))
  assertNoChrome(lines)

  const collapsed = renderTodoBlock({ todos, collapsed: true, width: 80, i18n, theme: colorTheme })
  assert.deepEqual(plain(collapsed), [' ▸ Todo · 1/3 done · ctrl+l'])
  assert.ok(collapsed[0]?.includes(colorTheme.muted('▸')))
  assertNoChrome(collapsed)

  assert.deepEqual(plain(renderTodoBlock({ todos: [], width: 80, i18n, theme: colorTheme })), [
    ' ▾ Todo · 0/0 done · ctrl+l',
  ])
  assert.deepEqual(renderTodoBlock({ todos, width: 0, i18n, theme: colorTheme }), [])
})

test('wraps long todo content without overflowing 80, 120 or very narrow widths', () => {
  const content = '中文任务选项 🚀 '.repeat(30)
  const todos = [{ content, status: 'in_progress' as const }]
  for (const width of [120, 80, 40, 12, 8, 4, 2, 1]) {
    const lines = renderTodoBlock({ todos, width, i18n, theme: colorTheme })
    assert.ok(lines.length > 1, `content wraps at ${width}`)
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width, `visible width ${visibleWidth(line)} > ${width}`)
      assert.doesNotMatch(line, /[\r\n]/u)
    }
    const text = plain(lines)
    if (width >= 40) assert.ok(text[0]?.includes('done') && text[0]?.includes('ctrl+l'))
    if (width < 20) {
      assert.ok(text[0]?.includes('…'), 'narrow header truncates with an ellipsis')
    }
    if (width >= 8) {
      assert.ok(text[1]?.startsWith('  ● '), 'the first row carries the status glyph')
      for (const row of text.slice(2)) {
        assert.ok(row.startsWith('    '), 'continuation rows are indented by four columns')
        assert.ok(!row.includes('●'), 'only the first row carries the status glyph')
      }
    }
  }
})

test('colourless todo output keeps status glyphs and strips external escapes and controls', () => {
  const todos = [
    { content: '\u001b[31mred\u001b[0m\nline\t\u0000\u009b', status: 'completed' as const },
    { content: 'plain', status: 'pending' as const },
  ]
  const lines = renderTodoBlock({ todos, width: 80, i18n, theme: plainTheme })
  const joined = lines.join('\n')
  assert.equal(joined.includes('\u001b'), false, 'colourless output has no ANSI escapes')
  assert.doesNotMatch(joined, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u)
  assert.deepEqual(plain(lines), [' ▾ Todo · 1/2 done · ctrl+l', '  ✓ red line', '  ○ plain'])
})

test('renders presented file rows with shortened home paths, optional descriptions and copy metadata', () => {
  const files = [
    { path: '/home/me/project/report.md', description: 'Final report' },
    { path: '/home/me/notes.txt' },
    { path: '/tmp/a b.txt', description: '' },
    { path: '/home/me', description: 'home itself' },
  ]
  const { lines, fileRows } = renderPresentedBlock({
    files,
    width: 120,
    home: '/home/me',
    i18n,
    theme: colorTheme,
  })
  assert.deepEqual(
    plain(lines).map((line) => line.trimEnd()),
    [
      ' ◆ Presented files (4) [click below to copy]',
      '  - report.md · ~/project/report.md — Final report',
      '  - notes.txt · ~/notes.txt',
      '  - a b.txt · /tmp/a b.txt',
      '  - me · ~ — home itself',
    ],
  )
  assert.ok(lines[0]?.includes(colorTheme.success('◆')))
  assert.equal(lines[0]?.includes(colorTheme.bold(colorTheme.success('Presented files'))), true)
  assert.equal(lines[0]?.includes(colorTheme.muted('(4)')), true)
  assert.ok(lines[0]?.includes(colorTheme.accent('[click below to copy]')), 'the hint uses the accent style')
  assert.ok(lines[0]?.includes(` ${colorTheme.accent('[click below to copy]')}`), 'a plain space precedes the hint')
  assert.equal(lines[0]?.includes('· click to copy'), false, 'the old muted hint is gone')
  assert.equal(lines[0]?.includes(colorTheme.muted('· click to copy')), false)
  assert.ok(lines[1]?.includes(colorTheme.muted('-')))
  assert.ok(lines[1]?.includes(colorTheme.accent('report.md')))
  assert.ok(lines[1]?.includes(colorTheme.muted('~/project/report.md')))
  assert.ok(lines[1]?.includes(colorTheme.muted('— Final report')))
  assert.ok(!lines[2]?.includes('—'))
  assert.deepEqual(fileRows, [
    { offset: 1, path: '/home/me/project/report.md' },
    { offset: 2, path: '/home/me/notes.txt' },
    { offset: 3, path: '/tmp/a b.txt' },
    { offset: 4, path: '/home/me' },
  ])
  assertNoChrome(lines)

  const noHome = renderPresentedBlock({ files, width: 120, i18n, theme: colorTheme })
  assert.ok(plain(noHome.lines)[1]?.includes('/home/me/project/report.md'))
  assert.deepEqual(renderPresentedBlock({ files: [], width: 120, i18n, theme: colorTheme }), {
    lines: [],
    fileRows: [],
  })
  assert.deepEqual(renderPresentedBlock({ files, width: 0, i18n, theme: colorTheme }), {
    lines: [],
    fileRows: [],
  })
})

test('truncates long presented paths and descriptions at 80, 120 and narrow widths', () => {
  const files = [
    {
      path: '/home/me/很长的目录/emoji🚀/report-with-a-very-long-file-name.md',
      description: '说明文字也很长 '.repeat(30),
    },
    { path: '/tmp/x', description: 'CJK 说明🚀' },
  ]
  for (const width of [120, 80, 40, 12, 4, 1]) {
    const { lines, fileRows } = renderPresentedBlock({
      files,
      width,
      home: '/home/me',
      i18n,
      theme: colorTheme,
    })
    assert.equal(lines.length, files.length + 1, 'one line per file')
    assert.equal(fileRows.length, files.length)
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width, `visible width ${visibleWidth(line)} > ${width}`)
      assert.doesNotMatch(line, /[\r\n]/u)
    }
    assert.deepEqual(
      fileRows.map((row) => row.offset),
      files.map((_, index) => index + 1),
    )
    assert.deepEqual(
      fileRows.map((row) => row.path),
      files.map((file) => file.path),
    )
    if (width >= 40) {
      assert.ok(plain(lines)[1]?.endsWith('…'), 'long file row truncates')
    }
    const header = plain(lines)[0] ?? ''
    assert.equal(header.includes('· click to copy'), false, 'no old muted hint at any width')
    if (width >= 80) {
      assert.equal(header.trimEnd(), ' ◆ Presented files (2) [click below to copy]')
    } else {
      assert.equal(header.includes('[click below to copy]'), false, `the hint is truncated or omitted at ${width}`)
    }
  }
})

test('colourless presented output strips external escapes and sanitizes copy paths', () => {
  const files = [
    {
      path: '/home/me/\u001b[31mred\u001b[0m/file\u0000name.txt',
      description: '\u001b[32mnote\u001b[0m\nsecond line',
    },
  ]
  const { lines, fileRows } = renderPresentedBlock({
    files,
    width: 120,
    home: '/home/me',
    i18n,
    theme: plainTheme,
  })
  const joined = lines.join('\n')
  assert.equal(joined.includes('\u001b'), false, 'colourless output has no ANSI escapes')
  assert.doesNotMatch(joined, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u)
  assert.deepEqual(plain(lines), [
    ' ◆ Presented files (1) [click below to copy]',
    '  - file name.txt · ~/red/file name.txt — note second line',
  ])
  assert.deepEqual(fileRows, [{ offset: 1, path: '/home/me/red/file name.txt' }])
})

test('header and block labels come from the i18n catalog', () => {
  const local = new I18n(en)
  local.setCatalog({
    ...en,
    'transcript.todo.title': 'Tasks',
    'transcript.todo.progress': '{done} of {total}',
    'transcript.todo.toggleKey': 'ctrl+k',
    'transcript.presented.title': 'Delivered',
    'transcript.presented.count': '[{count}]',
    'transcript.presented.copyHint': 'tap to copy',
  })
  const todo = renderTodoBlock({
    todos: [{ content: 'x', status: 'pending' }],
    width: 80,
    i18n: local,
    theme: plainTheme,
  })
  assert.equal(stripTerminalSequences(todo[0] ?? '').trim(), '▾ Tasks · 0 of 1 · ctrl+k')
  const presented = renderPresentedBlock({
    files: [{ path: '/tmp/x' }],
    width: 80,
    i18n: local,
    theme: colorTheme,
  })
  assert.equal(stripTerminalSequences(presented.lines[0] ?? '').trim(), '◆ Delivered [1] [tap to copy]')
  assert.ok(
    presented.lines[0]?.includes(colorTheme.accent('[tap to copy]')),
    'a custom catalog hint still uses the accent style',
  )
  assert.equal(presented.lines[0]?.includes('· tap to copy'), false)
  assert.equal(en['transcript.todo.title'], 'Todo')
  assert.equal(en['transcript.todo.progress'], '{done}/{total} done')
  assert.equal(en['transcript.todo.toggleKey'], 'ctrl+l')
  assert.equal(en['transcript.presented.title'], 'Presented files')
  assert.equal(en['transcript.presented.count'], '({count})')
  assert.equal(en['transcript.presented.copyHint'], 'click below to copy')
  assert.equal(en['transcript.codeBlock.copyHint'], 'click below to copy')
})

test('renderPresentedBlock shows the hint by default and hides it when showCopyHint is false', () => {
  const files = [{ path: '/tmp/one.txt' }, { path: '/tmp/two.txt' }]
  const base = { files, width: 80, home: '/home/me', i18n, theme: colorTheme }

  const defaults = renderPresentedBlock(base)
  assert.equal(stripTerminalSequences(defaults.lines[0] ?? '').trim(), '◆ Presented files (2) [click below to copy]')
  assert.ok(defaults.lines[0]?.includes(colorTheme.accent('[click below to copy]')))

  const visibleOptions: PresentedBlockOptions & { showCopyHint?: boolean } = { ...base, showCopyHint: true }
  const explicitVisible = renderPresentedBlock(visibleOptions)
  assert.equal(
    stripTerminalSequences(explicitVisible.lines[0] ?? '').trim(),
    '◆ Presented files (2) [click below to copy]',
  )

  const hiddenOptions: PresentedBlockOptions & { showCopyHint?: boolean } = { ...base, showCopyHint: false }
  const hidden = renderPresentedBlock(hiddenOptions)
  assert.equal(stripTerminalSequences(hidden.lines[0] ?? '').trim(), '◆ Presented files (2)')
  assert.equal(hidden.lines[0]?.includes('[click below to copy]'), false)
  assert.equal(hidden.lines[0]?.includes('click below to copy'), false)
  assert.equal(hidden.lines[0]?.includes('· click to copy'), false)
  assert.ok(hidden.lines[0]?.includes(colorTheme.success('◆')))
  assert.equal(hidden.lines[0]?.includes(colorTheme.bold(colorTheme.success('Presented files'))), true)
  assert.equal(hidden.lines[0]?.includes(colorTheme.muted('(2)')), true)
  assert.deepEqual(hidden.fileRows, defaults.fileRows)
  assert.deepEqual(hidden.lines.slice(1), defaults.lines.slice(1), 'file rows are unaffected by hint visibility')
})
