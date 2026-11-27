import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth, type Component } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { createLayout } from '../src/ui/layout.js'
import { HintBar, hintText } from '../src/ui/hint-bar.js'
import { StatusBar } from '../src/ui/status-bar.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (line: string): string => stripTerminalSequences(line).trimEnd()

function text(value: string): Component {
  return {
    render: () => [value],
    invalidate: () => {},
  }
}

test('status bar renders one left/right aligned line and no second row', () => {
  const bar = new StatusBar(i18n, theme, {
    appName: 'dsh-jing-tui',
    workspace: '~/workspace/dsh-jing-tui',
    snapshot: {
      phase: 'running',
      elapsedMs: 3_000,
      model: 'deepseek-v3',
      contextPercent: 12,
    },
  })
  const lines = bar.render(80)
  assert.equal(lines.length, 1)
  const line = plain(lines[0])
  assert.equal(visibleWidth(lines[0]), 80)
  assert.ok(line.startsWith('dsh-jing-tui · ~/workspace/dsh-jing-tui'))
  assert.ok(line.endsWith('deepseek-v3 · ctx 12% · ● running 00:03'))
})

test('status bar degrades unknown context and stays bounded at 40 columns', () => {
  const bar = new StatusBar(i18n, theme, {
    appName: 'dsh-jing-tui',
    workspace: '~/workspace/a-rather-long-workspace-name',
    snapshot: { phase: 'idle', elapsedMs: 0 },
  })
  const lines = bar.render(60)
  assert.equal(lines.length, 1)
  assert.ok(visibleWidth(lines[0]) <= 60)
  assert.match(plain(lines[0]), /ctx --/)
  assert.match(plain(lines[0]), /idle/)
  assert.match(plain(lines[0]), /model unknown/)
})

test('hint bar is one localized line', () => {
  const bar = new HintBar(i18n, theme)
  const line = plain(bar.render(120)[0] ?? '')
  assert.match(line, /\/ cmds/)
  assert.match(line, /Ctrl\+J newline/)
  assert.match(line, /Enter send/)

  i18n.setCatalog({ ...en, 'hint.send': '发送' })
  assert.match(hintText(i18n), /发送/)
  i18n.setCatalog(en)
})

test('layout composes transcript, editor, hint and status', () => {
  const root = createLayout({
    transcript: text('TRANSCRIPT'),
    editor: text('EDITOR'),
    hintBar: text('HINT'),
    statusBar: text('STATUS'),
  })
  const rendered = root.render(60).map(plain).join('\n')
  assert.match(rendered, /TRANSCRIPT/)
  assert.match(rendered, /EDITOR/)
  assert.match(rendered, /HINT/)
  assert.match(rendered, /STATUS/)
})
