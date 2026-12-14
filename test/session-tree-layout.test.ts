import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleWidth } from '@earendil-works/pi-tui'
import {
  formatTreeRow,
  TREE_LABEL_GAP,
  TREE_LABEL_MAX_WIDTH,
  TREE_LABEL_MIN_WIDTH,
  treeLabelWidth,
  type TreeRowLayout,
} from '../src/ui/session-tree-layout.js'
import type { TreeRow } from '../src/ui/session-tree.js'

function row(overrides: Partial<TreeRow> = {}): TreeRow {
  return {
    id: 'row',
    kind: 'user',
    depth: 0,
    label: 'user',
    text: 'hello',
    foldable: false,
    expanded: false,
    muted: false,
    ...overrides,
  }
}

function joined(layout: TreeRowLayout): string {
  return layout.segments.map((segment) => segment.text).join('')
}

test('treeLabelWidth measures indent plus label over the complete row set', () => {
  const rows = [
    row({ label: 'user' }),
    row({ kind: 'assistant', label: 'assistant' }),
    row({ kind: 'tool', depth: 1, label: 'bash' }),
  ]
  assert.equal(treeLabelWidth(rows, 78), 9, 'assistant is wider than the indented tool name')
  assert.equal(
    treeLabelWidth([row({ label: 'You' }), row({ kind: 'assistant', label: 'Assistant' })], 78),
    9,
  )
  assert.equal(treeLabelWidth([row({ label: 'user' })], 78), TREE_LABEL_MIN_WIDTH)
  assert.equal(treeLabelWidth([], 78), TREE_LABEL_MIN_WIDTH)
})

test('treeLabelWidth caps long labels at 12 and tightens by inner / 3', () => {
  const rows = [row({ kind: 'tool', depth: 1, label: 'mcp__very_long_tool_name' })]
  assert.equal(treeLabelWidth(rows, 120), TREE_LABEL_MAX_WIDTH)
  assert.equal(treeLabelWidth(rows, 30), 10, 'floor(30 / 3) = 10')
  assert.equal(treeLabelWidth(rows, 10), 3, 'floor(10 / 3) = 3')
  assert.equal(treeLabelWidth(rows, 1), 1)
})

test('treeLabelWidth uses display width for CJK labels and depth indentation', () => {
  const rows = [
    row({ label: '助手' }),
    row({ kind: 'thinking', depth: 1, label: '思考过程' }),
  ]
  // depth 1: two indent columns + four CJK characters = 2 + 8 = 10.
  assert.equal(treeLabelWidth(rows, 80), 10)
})

test('depth 0 and depth 1 content starts at the same column and matches the spec example', () => {
  const rows = [
    row({ label: 'You', foldable: true, text: 'hello' }),
    row({ kind: 'assistant', label: 'Assistant', text: 'done' }),
    row({ kind: 'tool', depth: 1, label: 'Read', text: 'src/ui/modal.ts', muted: true }),
  ]
  const labelWidth = treeLabelWidth(rows, 78)
  assert.equal(labelWidth, 9)
  const heading = formatTreeRow(rows[0]!, { selected: true, inner: 78, labelWidth })
  const assistant = formatTreeRow(rows[1]!, { selected: false, inner: 78, labelWidth })
  const child = formatTreeRow(rows[2]!, { selected: false, inner: 78, labelWidth })

  assert.equal(heading.plain, '❯ ▸ You        hello')
  assert.equal(assistant.plain, '    Assistant  done')
  assert.equal(child.plain, '      Read     src/ui/modal.ts')
  assert.equal(heading.plain.indexOf('hello'), child.plain.indexOf('src/ui/modal.ts'))
  assert.equal(assistant.plain.indexOf('done'), child.plain.indexOf('src/ui/modal.ts'))
  for (const layout of [heading, assistant, child]) {
    assert.equal(joined(layout), layout.plain)
    assert.ok(visibleWidth(layout.plain) <= 78)
    assert.equal(layout.plain, layout.plain.replace(/\s+$/u, ''))
  }
})

test('segments keep muted prefix and padded label, default gap and role-tagged content', () => {
  const userRow = row({ label: 'user', text: 'run tests' })
  const assistantRow = row({ kind: 'assistant', label: 'assistant', text: 'done' })
  const rows = [userRow, assistantRow]
  const labelWidth = treeLabelWidth(rows, 80)
  const user = formatTreeRow(userRow, { selected: true, inner: 78, labelWidth })
  assert.deepEqual(user.segments.map((segment) => segment.role), ['muted', 'muted', 'default', 'user'])
  assert.equal(user.segments[0]?.text, '❯   ')
  assert.equal(user.segments[1]?.text, 'user     ', 'label field carries its padding')
  assert.equal(user.segments[2]?.text, ' '.repeat(TREE_LABEL_GAP))
  assert.equal(user.segments[3]?.text, 'run tests')

  const assistant = formatTreeRow(assistantRow, { selected: false, inner: 78, labelWidth })
  assert.deepEqual(assistant.segments.map((segment) => segment.role), ['muted', 'muted', 'default', 'default'])
  assert.equal(assistant.segments[1]?.text, 'assistant')
  assert.equal(assistant.segments[3]?.text, 'done')
})

test('an overlong label is truncated with an ellipsis and keeps the content visible', () => {
  const rows = [
    row({ label: 'user', text: 'hello' }),
    row({
      kind: 'tool',
      depth: 1,
      label: 'mcp__very_long_tool_name',
      text: 'payload',
      muted: true,
    }),
  ]
  const labelWidth = treeLabelWidth(rows, 78)
  assert.equal(labelWidth, 12)
  const tool = formatTreeRow(rows[1]!, { selected: false, inner: 78, labelWidth })
  assert.match(tool.plain, /^ {6}mcp__very… {2}payload$/u)
  assert.ok(visibleWidth(tool.plain) <= 78)
  const user = formatTreeRow(rows[0]!, { selected: false, inner: 78, labelWidth })
  assert.equal(tool.plain.indexOf('payload'), user.plain.indexOf('hello'))
})

test('empty content stops at the label column and trims every trailing space', () => {
  const empty = row({ kind: 'turn', label: 'turn 1', text: '', muted: true })
  const layout = formatTreeRow(empty, { selected: false, inner: 40, labelWidth: 9 })
  assert.equal(layout.plain, '    turn 1')
  assert.equal(layout.plain, layout.plain.replace(/\s+$/u, ''))
  assert.equal(joined(layout), layout.plain)
})

test('CJK labels align and truncate by display width', () => {
  const rows = [
    row({ label: '助手', text: '回答' }),
    row({ kind: 'thinking', depth: 1, label: '思考过程', text: '推理', muted: true }),
  ]
  const labelWidth = treeLabelWidth(rows, 78)
  assert.equal(labelWidth, 10)
  const head = formatTreeRow(rows[0]!, { selected: false, inner: 78, labelWidth })
  const child = formatTreeRow(rows[1]!, { selected: false, inner: 78, labelWidth })
  const headColumn = visibleWidth(head.plain.slice(0, head.plain.indexOf('回答')))
  const childColumn = visibleWidth(child.plain.slice(0, child.plain.indexOf('推理')))
  assert.equal(headColumn, childColumn)
  assert.match(head.plain, /^ {4}助手/u)
  assert.match(child.plain, /^ {6}思考过程/u)

  const narrow = formatTreeRow(rows[1]!, { selected: false, inner: 78, labelWidth: 6 })
  assert.ok(visibleWidth(narrow.plain) <= 78)
  assert.match(narrow.plain, /思…/u, 'a 4-column field keeps the first CJK character plus the ellipsis')
  assert.ok(visibleWidth('思…') <= 4)
})

test('narrow widths stay bounded without wrapping, negative widths or trailing spaces', () => {
  const rows = [
    row({ label: 'user', text: 'a long body that should truncate', foldable: true }),
    row({
      kind: 'tool',
      depth: 1,
      label: 'very_long_tool_label',
      text: 'another long payload',
      muted: true,
    }),
  ]
  for (const inner of [80, 40, 30, 28, 20, 12, 8, 5, 1]) {
    const labelWidth = treeLabelWidth(rows, inner)
    for (const selected of [false, true]) {
      for (const item of rows) {
        const layout = formatTreeRow(item, { selected, inner, labelWidth })
        assert.ok(visibleWidth(layout.plain) <= inner, `inner ${inner}: ${layout.plain}`)
        assert.doesNotMatch(layout.plain, /\n/u)
        assert.equal(layout.plain, layout.plain.replace(/\s+$/u, ''))
        assert.equal(joined(layout), layout.plain)
        for (const segment of layout.segments) {
          assert.ok(visibleWidth(segment.text) >= 0)
        }
      }
    }
  }
})

test('SGR in row content survives layout and truncation without inventing resets', () => {
  const styled = row({ label: 'user', text: '\u001b[31mabcdef' })
  const labelWidth = treeLabelWidth([styled], 80)
  const full = formatTreeRow(styled, { selected: false, inner: 80, labelWidth })
  assert.ok(full.plain.includes('\u001b[31mabcdef'))

  const truncated = formatTreeRow(styled, { selected: false, inner: 12, labelWidth })
  assert.ok(truncated.plain.includes('\u001b[31m'))
  assert.ok(truncated.plain.endsWith('…'))
  assert.doesNotMatch(truncated.plain, /\u001b\[0m/u, 'no reset marker is invented')
  assert.ok(visibleWidth(truncated.plain) <= 12)

  const plain = formatTreeRow(row({ label: 'user', text: 'abcdef' }), {
    selected: false,
    inner: 12,
    labelWidth,
  })
  assert.equal(plain.plain.includes('\u001b'), false, 'plain content truncation adds no ANSI')
  assert.ok(plain.plain.endsWith('…'))
})

test('expanding a row with a longer label grows the column once', () => {
  const collapsed = [row({ label: 'user' }), row({ kind: 'assistant', label: 'assistant' })]
  const expanded = [
    ...collapsed,
    row({ kind: 'thinking', depth: 1, label: 'thinking' }),
  ]
  assert.equal(treeLabelWidth(collapsed, 78), 9)
  assert.equal(treeLabelWidth(expanded, 78), 10)
  assert.ok(treeLabelWidth(expanded, 78) > treeLabelWidth(collapsed, 78))
})
