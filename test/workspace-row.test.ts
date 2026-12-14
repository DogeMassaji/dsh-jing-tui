import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleWidth } from '@earendil-works/pi-tui'
import {
  layoutSessionBody,
  layoutWorkspaceBody,
  rowSegmentsText,
  type RowSegment,
} from '../src/ui/workspace-row.js'

function text(segments: readonly RowSegment[]): string {
  return rowSegmentsText(segments)
}

function assertFits(segments: readonly RowSegment[], width: number): string {
  const line = text(segments)
  assert.ok(visibleWidth(line) <= width, `"${line}" fits ${width} (got ${visibleWidth(line)})`)
  assert.doesNotMatch(line, /\s+$/u, 'no trailing whitespace')
  return line
}

test('a workspace body renders count, title, tags and path in order', () => {
  const line = assertFits(
    layoutWorkspaceBody({ count: 3, title: 'project', tags: ['[current]'], path: '~/project' }, 80),
    80,
  )
  assert.equal(line, '[3] project [current] · ~/project')
})

test('a zero count and no tags keep the row compact', () => {
  const line = assertFits(
    layoutWorkspaceBody({ count: 0, title: 'empty', tags: [], path: '~/empty' }, 80),
    80,
  )
  assert.equal(line, '[0] empty · ~/empty')
})

test('a long workspace path truncates before the title', () => {
  const line = assertFits(
    layoutWorkspaceBody(
      { count: 2, title: 'project', tags: [], path: '~/workspace/a-very-long-directory-name' },
      30,
    ),
    30,
  )
  assert.match(line, /^\[2\] project · ~\/workspace/u)
  assert.match(line, /…$/u)
})

test('when both title and path compete the path gives up first', () => {
  const line = assertFits(
    layoutWorkspaceBody(
      {
        count: 12,
        title: 'a-very-long-workspace-title',
        tags: ['[current]'],
        path: '~/workspace/another-long-directory',
      },
      34,
    ),
    34,
  )
  assert.match(line, /^\[12\] a-very-long-works/u)
  assert.doesNotMatch(line, /·/u)
  assert.match(line, /…/u)
  assert.doesNotMatch(line, /workspace\//u)
})

test('a path that cannot fit is dropped instead of becoming one ellipsis', () => {
  const line = assertFits(
    layoutWorkspaceBody({ count: 1, title: 'project', tags: [], path: '~/workspace/project' }, 16),
    16,
  )
  assert.doesNotMatch(line, / · /u)
  assert.doesNotMatch(line, /…/u)
  assert.equal(line, '[1] project')
})

test('workspace tags survive while the title keeps one column', () => {
  const line = assertFits(
    layoutWorkspaceBody(
      { count: 1, title: 'project', tags: ['[current]', '(unregistered)'], path: '~/p' },
      18,
    ),
    18,
  )
  assert.match(line, /^\[1\] /u)
  assert.match(line, /\[current\]/u)
})

test('a session body pins the time to the right edge', () => {
  const segments = layoutSessionBody(
    { pinned: true, title: 'Fix login', tags: ['[current]'], time: '5m' },
    40,
  )
  const line = assertFits(segments, 40)
  assert.match(line, /^★ Fix login \[current\] +· 5m$/u)
  assert.equal(visibleWidth(line), 40, 'the time ends on the right edge')
  assert.ok(segments.some((segment) => segment.role === 'title' && segment.text === 'Fix login'))
})

test('a long session title truncates but keeps the time', () => {
  const line = assertFits(
    layoutSessionBody(
      { pinned: false, title: 'A very long session title that will not fit', tags: [], time: '2h' },
      26,
    ),
    26,
  )
  assert.match(line, /…/u)
  assert.match(line, / · 2h$/u)
  assert.equal(visibleWidth(line), 26)
})

test('the time cell is dropped only when the row cannot hold a title', () => {
  const line = assertFits(
    layoutSessionBody(
      { pinned: false, title: 'Fix login', tags: [], time: '59 minutes ago' },
      12,
    ),
    12,
  )
  assert.doesNotMatch(line, /minutes/u)
  assert.match(line, /Fix/u)
})

test('very long session tags are clipped instead of overflowing', () => {
  const line = assertFits(
    layoutSessionBody(
      {
        pinned: false,
        title: 'x',
        tags: ['[current]', '[archived]', '[a-very-long-tag]'],
        time: '5m',
      },
      15,
    ),
    15,
  )
  assert.match(line, /…/u)
})

test('CJK titles are measured by display width', () => {
  const line = assertFits(
    layoutSessionBody({ pinned: false, title: '修复登录页', tags: ['[current]'], time: '5 分钟前' }, 40),
    40,
  )
  assert.match(line, /^修复登录页/u)
  assert.match(line, /5 分钟前$/u)
})

test('zero width yields no segments', () => {
  assert.deepEqual(layoutWorkspaceBody({ count: 1, title: 'x', tags: [], path: '~/x' }, 0), [])
  assert.deepEqual(layoutSessionBody({ pinned: false, title: 'x', tags: [], time: '5m' }, 0), [])
})

test('every row layout fits every width from 0 through 80', () => {
  const workspaces = [
    { count: 3, title: 'project', tags: ['[current]'], path: '~/p' },
    {
      count: 123,
      title: 'a-very-long-workspace-title',
      tags: ['[current]', '(unregistered)'],
      path: '~/workspace/another-long-directory',
    },
    { count: 0, title: '', tags: [], path: '' },
    { count: 1, title: '修复登录页', tags: ['[current]'], path: '~/项目/修复' },
  ]
  const sessions = [
    { pinned: true, title: 'Fix', tags: ['[current]'], time: '5m' },
    { pinned: false, title: '修复登录页', tags: ['[archived]'], time: '59 minutes ago' },
    { pinned: true, title: '', tags: [], time: '' },
    { pinned: false, title: 'x', tags: ['[a-very-long-tag]'], time: '1m' },
    { pinned: true, title: 'A long title that fights the tags and the clock', tags: ['[current]'], time: '2h' },
  ]
  for (let width = 0; width <= 80; width += 1) {
    for (const input of workspaces) {
      assertFits(layoutWorkspaceBody(input, width), width)
    }
    for (const input of sessions) {
      assertFits(layoutSessionBody(input, width), width)
    }
  }
})
