import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import yaml from 'yaml'
import { jsYaml } from './fixtures/yaml.js'

const { parse } = yaml

interface Entry {
  id?: string
  name?: string
  disabled?: unknown
  group?: boolean
  config?: unknown
}

const ids = ['standard', 'ptc', 'minimal', 'cordis'] as const

async function readPreset(
  id: string,
): Promise<{ metadata: Record<string, unknown>; metadataText: string; rows: Entry[]; text: string }> {
  const base = new URL(`../presets/${id}/`, import.meta.url)
  const metadataText = await readFile(new URL('preset.yml', base), 'utf8')
  const metadata = parse(metadataText) as Record<string, unknown>
  const text = await readFile(new URL('agent.cordis.yml', base), 'utf8')
  const rows = parse(text, jsYaml) as Entry[]
  return { metadata, metadataText, rows, text }
}

function find(rows: readonly Entry[], id: string): Entry | undefined {
  const walk = (list: readonly Entry[]): Entry | undefined => {
    for (const row of list) {
      if (row.id === id) return row
      if (Array.isArray(row.config)) {
        const nested = walk(row.config as Entry[])
        if (nested !== undefined) return nested
      }
    }
    return undefined
  }
  return walk(rows)
}

function jsExpression(value: unknown): string {
  assert.ok(value !== null && typeof value === 'object', 'expected a !!js expression node')
  const expression = (value as { __jsExpr?: unknown }).__jsExpr
  assert.equal(typeof expression, 'string', 'expected a !!js expression node')
  return expression as string
}

test('every built-in preset ships metadata and an entry-list composition', async () => {
  for (const id of ids) {
    const { metadata, metadataText, rows, text } = await readPreset(id)
    assert.equal(typeof metadata.name, 'string', `${id} name`)
    assert.equal(typeof metadata.description, 'string', `${id} description`)
    assert.equal(typeof metadata.order, 'number', `${id} order`)
    assert.equal(Array.isArray(rows), true, `${id} must be a top-level entry list`)
    assert.equal((rows[0] as unknown as { insert?: unknown }).insert, undefined, `${id} must not be a patch`)
    assert.equal(typeof rows[0]?.name, 'string', `${id} first row names a plugin`)
    const upstream = new RegExp(`dsh-web-app/presets/${id}[.]patch[.]yml`, 'u')
    assert.match(text, upstream, `${id} composition records its upstream source`)
    assert.match(metadataText, upstream, `${id} metadata records its upstream source`)
    assert.match(text, /DSH 0\.2\.3-alpha\.3/u, `${id} composition source version`)
    assert.match(metadataText, /DSH 0\.2\.3-alpha\.3/u, `${id} metadata source version`)
    assert.doesNotMatch(text, /0\.2\.3-alpha\.2/u, `${id} composition drops the old source version`)
    assert.doesNotMatch(metadataText, /0\.2\.3-alpha\.2/u, `${id} metadata drops the old source version`)
    assert.match(text, /!!js/u, `${id} preserves its js conditions`)
  }
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await readPreset(id)).metadata.order)), [1, 2, 3, 4])
})

test('standard exposes the full coding surface with js conditions', async () => {
  const { rows, text } = await readPreset('standard')
  for (const id of [
    'persona',
    'tool-bash',
    'tool-pwsh',
    'tool-fs',
    'skill-filesystem',
    'tool-ask-user',
    'tool-web',
    'tool-cordis',
  ]) {
    assert.ok(find(rows, id) !== undefined, `standard has ${id}`)
  }
  assert.equal(find(rows, 'tool-bash')?.disabled !== undefined, true)
  assert.match(text, /!!js process\.platform === 'win32'/u)
  assert.match(text, /!!js process\.getBuiltinModule\('node:path'\)/u)
  assert.equal(find(rows, 'tool-executor-ptc'), undefined)
})

test('standard and ptc mount the renamed document and registry tools', async () => {
  for (const id of ['standard', 'ptc'] as const) {
    const { rows, text } = await readPreset(id)
    const document = find(rows, 'tool-document')
    assert.ok(document !== undefined, `${id} has tool-document`)
    assert.equal(document?.name, '@deepseek-ai/dsh-tool-document', `${id} tool-document names the new package`)
    assert.equal(find(rows, 'tool-office'), undefined, `${id} drops tool-office`)
    assert.doesNotMatch(text, /@deepseek-ai\/dsh-tool-office/u, `${id} drops the old office package`)
  }

  const ptc = await readPreset('ptc')
  const registry = find(ptc.rows, 'tool-registry-ptc')
  assert.ok(registry !== undefined, 'ptc has tool-registry-ptc')
  assert.equal(registry?.name, '@deepseek-ai/dsh-tool-registry-ptc', 'ptc tool-registry-ptc names the new package')
  assert.equal(find(ptc.rows, 'tool-executor-ptc'), undefined, 'ptc drops tool-executor-ptc')
  assert.doesNotMatch(ptc.text, /@deepseek-ai\/dsh-tool-executor-ptc/u, 'ptc drops the old executor package')
})

test('editing presets leave apply_patch at the host default and never set applyPatch: false', async () => {
  for (const id of ['standard', 'ptc', 'cordis'] as const) {
    const { rows } = await readPreset(id)
    const fs = find(rows, 'tool-fs')
    assert.ok(fs !== undefined, `${id} has tool-fs`)
    const config = fs?.config
    if (config !== undefined) {
      assert.equal(typeof config, 'object', `${id} tool-fs config is an object`)
      assert.notEqual(config, null, `${id} tool-fs config is not null`)
      assert.equal(Object.hasOwn(config as object, 'applyPatch'), false, `${id} tool-fs has no applyPatch key`)
    }
  }
  for (const id of ids) {
    const { text, metadataText } = await readPreset(id)
    assert.doesNotMatch(text, /applyPatch\s*:\s*false/u, `${id} composition has no applyPatch: false`)
    assert.doesNotMatch(metadataText, /applyPatch\s*:\s*false/u, `${id} metadata has no applyPatch: false`)
  }
})

function skillDirExpression(rows: readonly Entry[]): string {
  const config = find(rows, 'skill-filesystem')?.config as { customSkillDirs?: unknown[] } | undefined
  assert.ok(Array.isArray(config?.customSkillDirs) && config.customSkillDirs.length > 0, 'customSkillDirs is declared')
  return jsExpression(config.customSkillDirs[0])
}

test('ptc shares the upstream skill dirs, gates the plugin manager and disables workflow rows', async () => {
  const ptc = await readPreset('ptc')
  const standard = await readPreset('standard')
  const cordis = await readPreset('cordis')
  assert.ok(find(ptc.rows, 'tool-registry-ptc') !== undefined)
  const skillDir = skillDirExpression(ptc.rows)
  assert.equal(skillDir, skillDirExpression(standard.rows))
  assert.equal(skillDir, skillDirExpression(cordis.rows))
  assert.match(skillDir, /@deepseek-ai\/dsh-agent-preset\/package\.json/u)
  assert.match(skillDir, /'skills'/u)
  assert.match(ptc.text, /!!js/u)

  const manager = find(ptc.rows, 'tool-plugin-manager')
  assert.notEqual(manager?.disabled, true, 'plugin manager uses a js expression, not a literal true')
  assert.equal(jsExpression(manager?.disabled), "!ctx.get('profileContext')")
  assert.equal(find(ptc.rows, 'workflow-ptc')?.disabled, true)
  assert.equal(find(ptc.rows, 'tool-workflow')?.disabled, true)
})

test('minimal keeps only terminal, image reading and compaction', async () => {
  const { rows } = await readPreset('minimal')
  assert.deepEqual(
    rows.map((row) => row.id),
    ['persona', 'tool-fs', 'compaction', 'persistent-shell'],
  )
  assert.equal(rows.length, 4)
  assert.ok(find(rows, 'persistent-shell') !== undefined)
  const fs = find(rows, 'tool-fs')
  assert.deepEqual(fs?.config, { read: false, readImage: true, write: false, edit: false })
  assert.equal(find(rows, 'tool-web'), undefined)
  assert.equal(find(rows, 'tool-bash'), undefined)
  assert.equal(find(rows, 'tool-cordis'), undefined)
})

test('cordis adds the creator tool surface and excludes plugin-only skills', async () => {
  const { rows } = await readPreset('cordis')
  for (const id of ['tool-cordis', 'tool-ask-user', 'tool-plugin-manager', 'tool-plugin-market']) {
    assert.ok(find(rows, id) !== undefined, `cordis has ${id}`)
  }
  assert.equal(find(rows, 'tool-executor-ptc'), undefined)
  const config = find(rows, 'tool-skill')?.config as { excludedSkills?: unknown } | undefined
  assert.deepEqual(config?.excludedSkills, ['official-plugins', 'personalized-pages'])
})
