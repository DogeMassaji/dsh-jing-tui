import assert from 'node:assert/strict'
import test from 'node:test'

const live = process.env.DSH_TUI_PROVIDER_LIVE === '1'
const deepseekKey = process.env.DEEPSEEK_API_KEY
const openaiKey = process.env.OPENAI_API_KEY
const anthropicKey = process.env.ANTHROPIC_API_KEY
const hasCredential = (deepseekKey ?? openaiKey ?? anthropicKey) !== undefined

/**
 * Optional live smoke. Default skip keeps CI offline and credential-free;
 * set DSH_TUI_PROVIDER_LIVE=1 with a real provider key to run it.
 */
test(
  'provider live smoke (opt-in)',
  { skip: !live ? 'set DSH_TUI_PROVIDER_LIVE=1 with a real provider key' : !hasCredential ? 'no provider credential in the environment' : false },
  async () => {
    const request = deepseekKey !== undefined
      ? { url: 'https://api.deepseek.com/models', headers: { Authorization: `Bearer ${deepseekKey}` } }
      : openaiKey !== undefined
        ? { url: 'https://api.openai.com/v1/models', headers: { Authorization: `Bearer ${openaiKey}` } }
        : { url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': anthropicKey ?? '', 'anthropic-version': '2023-06-01' } }
    const response = await fetch(request.url, { headers: request.headers })
    assert.ok(response.ok, `provider endpoint answered HTTP ${response.status}`)
  },
)
