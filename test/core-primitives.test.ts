import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import type { GlobalSettings } from '../src/core/ports/preferences.js'
import type { PreferencesStore } from '../src/core/ports/preferences.js'
import type { Scheduler } from '../src/core/ports/scheduler.js'
import type { ImageLineCodec } from '../src/core/text/sanitize.js'
import type { InteractionDecision } from '../src/core/interaction/router.js'
import { decideInteractionRoute } from '../src/core/interaction/router.js'
import {
  formatDate,
  formatJobClock,
  formatJobElapsed,
  formatMessageTime,
  formatTokenCount,
  formatTokenRate,
} from '../src/core/format.js'
import { redactSecretText } from '../src/core/security/redact.js'
import {
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  MAX_PENDING_IMAGES,
  type PendingImage,
} from '../src/core/attachment/types.js'
import { createImageLineCodec, sanitizeLine, stripUnsafeEscapes } from '../src/core/text/sanitize.js'

function coreFiles(directory = 'src/core'): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...coreFiles(path))
    else if (path.endsWith('.ts')) files.push(path)
  }
  return files
}

test('core sources use only relative core imports, no DSH/Node/UI/third-party imports', () => {
  const forbiddenImport =
    /from\s+['"](node:|@deepseek-ai\/|@earendil-works\/|@silvia-odwyer\/|\.\.\/\.\.\/|\.\.\/(?:dsh|ui|app|plugin|presets|adapters|i18n|shared)\/)/u
  for (const file of coreFiles()) {
    const text = readFileSync(file, 'utf8')
    for (const line of text.split('\n')) {
      if (!/^\s*(?:import|export)\b/u.test(line)) continue
      assert.equal(forbiddenImport.test(line), false, `${relative('.', file)}: forbidden import ${line.trim()}`)
    }
  }
})

test('core sources do not read ambient time, randomness or timers', () => {
  const impure =
    /\b(?:Date\.now|Math\.random)\s*\(|\bnew Date\s*\(\s*\)|\b(?:setTimeout|setInterval|queueMicrotask)\s*\(/u
  for (const file of coreFiles()) {
    if (relative('.', file).endsWith('core/ports/scheduler.ts')) continue
    const text = readFileSync(file, 'utf8')
    assert.equal(impure.test(text), false, `${relative('.', file)} performs impure time/random/timer access`)
  }
})

test('image line codec binds a private nonce and rejects forged or hostile rows', () => {
  assert.throws(() => createImageLineCodec(''), /invalid image line nonce/u)
  assert.throws(() => createImageLineCodec('a\u0000b'), /invalid image line nonce/u)
  const codec: ImageLineCodec = createImageLineCodec('nonce-1')
  const kitty = '\u001b_Ga=T,f=100;AAAA\u001b\\'
  const iterm = '\u001b]1337;File=inline=1;base64,BBBB\u0007'
  assert.equal(codec.mark(kitty), `\u0000jing:image:nonce-1\u0000${kitty}`)
  assert.equal(codec.isMarked(codec.mark(kitty)), true)
  assert.equal(codec.isMarked(kitty), false)
  assert.equal(codec.sanitizeRenderedLine(codec.mark(kitty)), kitty)
  assert.equal(codec.sanitizeRenderedLine(codec.mark(iterm)), iterm)
  // A row carrying the marker but a malformed image payload falls back to sanitizing.
  assert.equal(codec.sanitizeRenderedLine(codec.mark('\u001b_Gbad\u001b[2J\u001b\\')), '')
  // A forged unmarked image sequence cannot survive ordinary sanitization.
  assert.equal(sanitizeLine(kitty), '')
  // A codec bound to another nonce does not trust this marker.
  const other = createImageLineCodec('nonce-2')
  assert.equal(other.isMarked(codec.mark(kitty)), false)
  assert.equal(other.sanitizeRenderedLine(codec.mark(kitty)), ' jing:image:nonce-1 ')
})

test('sanitize strips terminal control sequences but preserves SGR and sanitizes blocks', () => {
  assert.equal(stripUnsafeEscapes('\u001b[31mred\u001b[0m'), '\u001b[31mred\u001b[0m')
  assert.equal(sanitizeLine('a\tb'), 'a   b')
  assert.equal(sanitizeLine('a\nb\rc'), 'a bc')
  assert.equal(sanitizeLine('a\u0007b\u001b]0;title\u0007c'), 'a bc')
  assert.deepEqual(createImageLineCodec('nonce-1').sanitizeLines(['a\tb', 'c\nd', 'e\u001b[2Jf']), [
    'a   b',
    'c d',
    'ef',
  ])
})

test('secret redaction covers assignments, schemes, URLs, query params and explicit copies', () => {
  assert.equal(redactSecretText('api_key: sk-secret'), 'api_key: [redacted]')
  assert.equal(redactSecretText('Authorization=Bearer abc.def'), 'Authorization=[redacted]')
  assert.equal(redactSecretText('failed with sk-live-1234567890'), 'failed with [redacted]')
  assert.equal(redactSecretText('token is my-secret-value', ['my-secret-value']), 'token is [redacted]')
  assert.equal(redactSecretText('{"api_key":"json-secret","model":"m"}'), '{"api_key":[redacted],"model":"m"}')
  assert.equal(
    redactSecretText('fetch https://alice:hunter2@example.com/path failed'),
    'fetch https://[redacted]@example.com/path failed',
  )
  assert.equal(
    redactSecretText('GET https://x.test/v1?api_key=qsecret&model=m'),
    'GET https://x.test/v1?api_key=[redacted]&model=m',
  )
  assert.equal(redactSecretText('ordinary line'), 'ordinary line')
})

test('pure formatting helpers match the status bar and transcript rules', () => {
  assert.equal(formatTokenCount(1234), '1.2k')
  assert.equal(formatTokenCount(49_369), '49k')
  assert.equal(formatTokenCount(1_000_000), '1M')
  assert.equal(formatTokenCount(Number.NaN), '0')
  assert.equal(formatTokenRate(4.5), '4.5')
  assert.equal(formatTokenRate(42.5), '43')
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  assert.equal(formatDate(new Date(2026, 0, 2, 3, 4, 0).getTime()), '2026-01-02 03:04')
  assert.equal(formatMessageTime(new Date(2026, 11, 14, 9, 5, 7).getTime(), now), '09:05:07')
  assert.equal(formatMessageTime(new Date(2026, 0, 2, 3, 4, 5).getTime(), now), '2026/01/02 03:04:05')
  assert.equal(formatJobElapsed(now - 65_000, now), '1:05')
  assert.equal(formatJobClock(new Date(2026, 0, 2, 23, 5, 0).getTime(), now), '01-02 23:05')
})

test('core ports are structurally implementable without external services', async () => {
  const timers: number[] = []
  const scheduler: Scheduler = {
    now: () => 123,
    setTimeout: (_callback, ms) => {
      timers.push(ms)
      return { cancel() {} }
    },
    setInterval: (_callback, ms) => {
      timers.push(ms)
      return { cancel() {} }
    },
  }
  scheduler.setTimeout(() => {}, 10)
  assert.equal(scheduler.now(), 123)
  assert.deepEqual(timers, [10])

  const settings: GlobalSettings = {
    stepsView: 'afterTurn',
    thinkingView: 'fold',
    toolsView: 'fold',
    sendWhileRunning: 'interject',
  }
  const store: PreferencesStore = {
    load: () => ({ preset: 'standard', permission: 'workspace-write', settings }),
    preset: () => 'standard',
    permission: () => 'workspace-write',
    settings: () => settings,
    setPreset: () => {},
    setPermission: () => {},
    setSettings: () => {},
    resumeHistory: () => [],
    setResumeHistory: () => {},
  }
  assert.equal(store.load().preset, 'standard')

  const decisions: InteractionDecision[] = [decideInteractionRoute('current'), decideInteractionRoute('background')]
  assert.deepEqual(decisions, [
    { route: 'dialog' },
    { route: 'fail-closed', outcome: 'unavailable', reason: 'background-session' },
  ])
})

test('interaction/attachment core DTOs carry the expected policy and error semantics', () => {
  const image: PendingImage = { name: 'a.png', mediaType: 'image/png', data: new Uint8Array([1]) }
  assert.equal(MAX_PENDING_IMAGES, 4)
  assert.equal(image.name, 'a.png')
  assert.equal(new ImageUnsupportedError('m1').model, 'm1')
  assert.match(new ImageUnsupportedError('m1').message, /does not support image input/u)
  assert.match(new ImageRejectedError('too large').message, /too large/u)
  assert.match(new ImageAttachmentsUnavailableError().message, /unavailable/u)
})
