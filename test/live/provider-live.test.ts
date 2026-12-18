import assert from 'node:assert/strict'
import test from 'node:test'

const live = process.env.DSH_TUI_PROVIDER_LIVE?.trim() === '1'
const readKey = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value === undefined || value === '' ? undefined : value
}
const deepseekKey = readKey('DEEPSEEK_API_KEY')
const openaiKey = readKey('OPENAI_API_KEY')
const anthropicKey = readKey('ANTHROPIC_API_KEY')
const hasCredential = deepseekKey !== undefined || openaiKey !== undefined || anthropicKey !== undefined

/**
 * Optional live smoke. Default `npm test` keeps CI offline and credential-free;
 * set DSH_TUI_PROVIDER_LIVE=1 with a real non-empty provider key to run it via
 * `npm run test:live`.
 */
test('provider live smoke (opt-in)', {
  skip: !live
    ? 'set DSH_TUI_PROVIDER_LIVE=1 and a provider key, then run npm run test:live'
    : !hasCredential
      ? 'no non-empty provider credential in the environment'
      : false,
  timeout: 30_000,
}, async () => {
  const request =
    deepseekKey !== undefined
      ? { url: 'https://api.deepseek.com/models', headers: { Authorization: `Bearer ${deepseekKey}` } }
      : openaiKey !== undefined
        ? { url: 'https://api.openai.com/v1/models', headers: { Authorization: `Bearer ${openaiKey}` } }
        : {
            url: 'https://api.anthropic.com/v1/models',
            headers: { 'x-api-key': anthropicKey ?? '', 'anthropic-version': '2023-06-01' },
          }
  const response = await fetch(request.url, { headers: request.headers, signal: AbortSignal.timeout(25_000) })
  assert.ok(response.ok, `provider endpoint answered HTTP ${response.status}`)
})
