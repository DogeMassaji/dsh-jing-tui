import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import yaml from 'yaml'

const { parse } = yaml

/** Match the host Loader dialect: `!!js` stays a scalar expression object. */
const jsExpression = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (value: string): { __jsExpr: string } => ({ __jsExpr: value }),
}

interface Entry {
  id?: string
  name?: string
  disabled?: unknown
  group?: boolean
  config?: unknown
}

const ids = ['standard', 'ptc', 'minimal', 'cordis'] as const

async function readPreset(id: string): Promise<{ metadata: Record<string, unknown>; rows: Entry[]; text: string }> {
  const base = new URL(`../presets/${id}/`, import.meta.url)
  const metadata = parse(await readFile(new URL('preset.yml', base), 'utf8')) as Record<string, unknown>
  const text = await readFile(new URL('agent.cordis.yml', base), 'utf8')
  const rows = parse(text, { customTags: [jsExpression] }) as Entry[]
  return { metadata, rows, text }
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

test('every built-in preset ships metadata and an entry-list composition', async () => {
  for (const id of ids) {
    const { metadata, rows, text } = await readPreset(id)
    assert.equal(typeof metadata.name, 'string', `${id} name`)
    assert.equal(typeof metadata.description, 'string', `${id} description`)
    assert.equal(typeof metadata.order, 'number', `${id} order`)
    assert.equal(Array.isArray(rows), true, `${id} must be a top-level entry list`)
    assert.equal((rows[0] as unknown as { insert?: unknown }).insert, undefined, `${id} must not be a patch`)
    assert.equal(typeof rows[0]?.name, 'string', `${id} first row names a plugin`)
    assert.match(text, /dsh-web-app\/presets/u, `${id} records its upstream source`)
  }
  assert.deepEqual(
    (await Promise.all(ids.map(async (id) => (await readPreset(id)).metadata.order))),
    [1, 2, 3, 4],
  )
})

test('standard exposes the full coding surface with js conditions', async () => {
  const { rows, text } = await readPreset('standard')
  for (const id of ['persona', 'tool-bash', 'tool-pwsh', 'tool-fs', 'skill-filesystem', 'tool-ask-user', 'tool-web']) {
    assert.ok(find(rows, id) !== undefined, `standard has ${id}`)
  }
  assert.equal(find(rows, 'tool-bash')?.disabled !== undefined, true)
  assert.match(text, /!!js process\.platform === 'win32'/u)
  assert.match(text, /!!js process\.getBuiltinModule\('node:path'\)/u)
  assert.equal(find(rows, 'tool-executor-ptc'), undefined)
})

test('ptc adds the batch tool executor and disables workflow rows', async () => {
  const { rows } = await readPreset('ptc')
  assert.ok(find(rows, 'tool-executor-ptc') !== undefined)
  assert.equal(find(rows, 'skill-filesystem')?.config, undefined)
  assert.equal(find(rows, 'tool-workflow')?.disabled, true)
})

test('minimal keeps only terminal, image reading and compaction', async () => {
  const { rows } = await readPreset('minimal')
  assert.equal(rows.length, 4)
  assert.ok(find(rows, 'persistent-shell') !== undefined)
  const fs = find(rows, 'tool-fs')
  assert.deepEqual(fs?.config, { read: false, readImage: true, write: false, edit: false })
  assert.equal(find(rows, 'tool-web'), undefined)
  assert.equal(find(rows, 'tool-bash'), undefined)
})

test('cordis adds the creator tool surface', async () => {
  const { rows } = await readPreset('cordis')
  for (const id of ['tool-cordis', 'tool-ask-user', 'tool-plugin-manager', 'tool-plugin-market']) {
    assert.ok(find(rows, id) !== undefined, `cordis has ${id}`)
  }
  assert.equal(find(rows, 'tool-executor-ptc'), undefined)
})
