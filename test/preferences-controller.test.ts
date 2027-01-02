import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import type { GlobalSettings } from '../src/core/preferences/settings.js'
import type { SubagentModelSelectionSettingsLike } from '../src/core/ports/services.js'
import { DEFAULT_SETTINGS } from '../src/core/preferences/settings.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { type PreferencesDefaults, PreferencesController } from '../src/app/preferences-controller.js'
import { createTheme } from '../src/ui/theme.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function harness(
  options: {
    persistError?: Error
    missingStore?: boolean
    subagentModelSelection?: SubagentModelSelectionSettingsLike
  } = {},
): {
  controller: PreferencesController
  host: DialogHost
  applied: Array<Partial<GlobalSettings>>
  persisted: Array<Partial<GlobalSettings>>
  renders: boolean[]
  notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }>
  values: GlobalSettings
} {
  const host = new DialogHost()
  const applied: Array<Partial<GlobalSettings>> = []
  const persisted: Array<Partial<GlobalSettings>> = []
  const renders: boolean[] = []
  const notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }> = []
  const values: GlobalSettings = { ...DEFAULT_SETTINGS }
  const defaults: PreferencesDefaults = {
    preset: () => undefined,
    permission: () => undefined,
    setPreset: () => {},
    setPermission: () => {},
    setSettings: (next) => {
      if (options.persistError !== undefined) throw options.persistError
      persisted.push(next)
    },
  }
  const controller = new PreferencesController({
    dialogs: host,
    prompts: { choose: async () => undefined },
    notices: new NoticeService({
      notice: (level, key, params) => notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: () => {},
    }),
    i18n: new I18n(en),
    theme: createTheme('256color'),
    modalMaxRows: () => 20,
    requestRender: (force) => renders.push(force === true),
    currentAgent: () => undefined,
    presets: () => undefined,
    permissions: () => undefined,
    defaults: () => (options.missingStore === true ? undefined : defaults),
    isBlankSession: () => undefined,
    remote: async () => false,
    ...(options.subagentModelSelection === undefined ? {} : { subagentModelSelection: options.subagentModelSelection }),
    viewSettings: {
      read: () => ({ ...values }),
      apply: (next) => {
        Object.assign(values, next)
        applied.push(next)
      },
    },
  })
  return { controller, host, applied, persisted, renders, notices, values }
}

test('showSettings applies and persists changes immediately and closes on cancel', async () => {
  const h = harness()
  h.controller.showSettings()
  assert.equal(h.host.size, 1)
  const view = h.host.top?.view
  assert.ok(view !== undefined)
  assert.match(stripTerminalSequences(view.render(80).join('\n')), /Settings/u)
  view.handleInput('\u001b[C')
  assert.deepEqual(h.applied, [{ stepsView: 'fold' }])
  assert.deepEqual(h.persisted, [{ stepsView: 'fold' }])
  assert.equal(h.values.stepsView, 'fold')
  assert.deepEqual(h.renders, [true])
  view.handleInput('\u001b')
  assert.equal(h.host.size, 0)
  assert.deepEqual(h.notices, [])
})

test('a missing defaults store still applies the setting and warns that it is session-only', () => {
  const h = harness({ missingStore: true })
  h.controller.setViewSetting('thinkingView', true)
  assert.deepEqual(h.applied, [{ thinkingView: 'expand' }])
  assert.equal(h.values.thinkingView, 'expand')
  assert.deepEqual(h.notices.at(-1), {
    level: 'warn',
    key: 'command.settings.unavailable',
  })
})

test('settings persistence failures warn without aborting the change', () => {
  const h = harness({ persistError: new Error('read-only store') })
  h.controller.showSettings()
  h.host.top?.view.handleInput('\u001b[C')
  assert.deepEqual(h.applied, [{ stepsView: 'fold' }])
  assert.deepEqual(h.notices.at(-1), {
    level: 'warn',
    key: 'command.settings.failed',
    params: { reason: 'read-only store' },
  })
  assert.deepEqual(h.renders, [true])
})

test('setViewSetting applies and persists Ctrl+T/Ctrl+O style toggles', () => {
  const h = harness()
  h.controller.setViewSetting('thinkingView', true)
  h.controller.setViewSetting('toolsView', false)
  assert.deepEqual(h.applied, [{ thinkingView: 'expand' }, { toolsView: 'fold' }])
  assert.deepEqual(h.persisted, [{ thinkingView: 'expand' }, { toolsView: 'fold' }])
  assert.equal(h.values.thinkingView, 'expand')
  assert.equal(h.values.toolsView, 'fold')
  assert.equal(h.host.size, 0)
})

test('showSettings exposes the host subagent model selection switch and reports save failures', async () => {
  let enabled = false
  let fail = false
  const writes: boolean[] = []
  const control: SubagentModelSelectionSettingsLike = {
    read: () => ({ enabled }),
    setEnabled: async (next) => {
      writes.push(next)
      if (fail) throw new Error('SETTINGS_CONFLICT')
      enabled = next
    },
  }
  const h = harness({ subagentModelSelection: control })
  h.controller.showSettings()
  const view = h.host.top?.view
  assert.ok(view !== undefined)
  const text = (): string => stripTerminalSequences(view.render(80).join('\n'))
  for (let step = 0; step < 4; step += 1) view.handleInput('\u001b[B')
  assert.match(text(), /❯ subagent model selection +off/u)
  view.handleInput('\u001b[C')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(writes, [true])
  assert.equal(enabled, true)
  assert.match(text(), /❯ subagent model selection +on/u)
  assert.ok(h.renders.includes(true))

  fail = true
  view.handleInput('\u001b[C')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(writes, [true, false])
  assert.match(text(), /❯ subagent model selection +on/u)
  assert.deepEqual(h.notices.at(-1), {
    level: 'warn',
    key: 'command.settings.failed',
    params: { reason: 'SETTINGS_CONFLICT' },
  })
})

test('settings modal remains usable after a persistence failure and closes later', async () => {
  const h = harness({ persistError: new Error('disk full') })
  h.controller.showSettings()
  const view = h.host.top?.view
  assert.ok(view !== undefined)
  view.handleInput('\u001b[B')
  view.handleInput('\u001b[C')
  await tick()
  assert.match(String(h.notices.at(-1)?.key), /command\.settings\.failed/u)
  assert.equal(h.host.size, 1)
  view.handleInput('\u001b')
  assert.equal(h.host.size, 0)
})
