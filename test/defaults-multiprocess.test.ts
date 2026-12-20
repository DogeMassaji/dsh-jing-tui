import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const defaultsModuleUrl = new URL('../src/adapters/platform/preferences.ts', import.meta.url).href
const tsxImport = import.meta.resolve('tsx')

interface ChildResult {
  code: number | null
  stderr: string
}

const spawnChild = (script: string, env: Record<string, string>): Promise<ChildResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', tsxImport, '--input-type=module', '-e', script], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code, stderr }))
  })

const runChild = async (script: string, env: Record<string, string>): Promise<void> => {
  const result = await spawnChild(script, env)
  if (result.code !== 0) {
    throw new Error(`child exited with ${String(result.code)}: ${result.stderr}`)
  }
}

function deadProcessPid(): number {
  const result = spawnSync(process.execPath, ['-e', ''])
  assert.ok(result.pid !== undefined, 'could not spawn a short-lived child')
  return result.pid
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'jing-defaults-proc-'))
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

const barrierScript = (body: string): string =>
  `import { existsSync, writeFileSync } from 'node:fs'
   import { join } from 'node:path'
   import { DefaultsStore } from ${JSON.stringify(defaultsModuleUrl)}
   const dir = process.env.DEFAULTS_DIR
   const id = process.env.WORKER_ID
   writeFileSync(join(dir, id + '.ready'), '1')
   const total = Number(process.env.WORKER_COUNT ?? '2')
   const deadline = Date.now() + 5000
   while (Date.now() < deadline) {
     let ready = 0
     for (let i = 0; i < total; i += 1) if (existsSync(join(dir, i + '.ready'))) ready += 1
     if (ready === total) break
   }
   const store = new DefaultsStore({ path: join(dir, 'defaults.json'), lockTimeoutMs: 5000 })
   ${body}
  `

test('two real processes writing different fields keep both updates', { timeout: 15_000 }, async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'defaults.json')
    writeFileSync(path, JSON.stringify({ futureFlag: true }), 'utf8')
    const shared = { DEFAULTS_DIR: dir, WORKER_COUNT: '2' }
    const scripts = [barrierScript("store.setPreset('ptc')"), barrierScript("store.setPermission('read-only')")]
    await Promise.all(scripts.map((script, index) => runChild(script, { ...shared, WORKER_ID: String(index) })))
    const written = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(written.preset, 'ptc')
    assert.equal(written.permission, 'read-only')
    assert.equal(written.futureFlag, true)
  })
})

test('four real processes writing different top-level and nested fields lose no update', {
  timeout: 20_000,
}, async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'defaults.json')
    writeFileSync(path, JSON.stringify({ futureFlag: true, settings: { futureKey: 7 } }), 'utf8')
    const bodies = [
      "store.setPreset('minimal')",
      "store.setPermission('read-only')",
      "store.setSettings({ thinkingView: 'expand' })",
      "store.setResumeHistory(['session-a'])",
    ]
    await Promise.all(
      bodies.map((body, index) =>
        runChild(barrierScript(body), {
          DEFAULTS_DIR: dir,
          WORKER_ID: String(index),
          WORKER_COUNT: String(bodies.length),
        }),
      ),
    )
    const written = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(written.preset, 'minimal')
    assert.equal(written.permission, 'read-only')
    assert.equal(written.settings.thinkingView, 'expand')
    assert.equal(written.settings.futureKey, 7)
    assert.equal(written.futureFlag, true)
    assert.deepEqual(written.resumeHistory, ['session-a'])
  })
})

test('two real processes writing the same field converge to one complete winner', { timeout: 15_000 }, async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'defaults.json')
    writeFileSync(path, JSON.stringify({ futureFlag: true }), 'utf8')
    const bodies = ["store.setPreset('ptc')", "store.setPreset('minimal')"]
    await Promise.all(
      bodies.map((body, index) =>
        runChild(barrierScript(body), {
          DEFAULTS_DIR: dir,
          WORKER_ID: String(index),
          WORKER_COUNT: String(bodies.length),
        }),
      ),
    )
    const written = JSON.parse(readFileSync(path, 'utf8'))
    assert.ok(written.preset === 'ptc' || written.preset === 'minimal')
    assert.equal(written.permission, 'workspace-write')
    assert.equal(written.futureFlag, true)
  })
})

test('concurrent writers recover from a stale lock without losing fields', { timeout: 20_000 }, async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'defaults.json')
    writeFileSync(path, JSON.stringify({ futureFlag: true }), 'utf8')
    const lockPath = `${path}.lock`
    writeFileSync(lockPath, `${deadProcessPid()}:stale-token:${Date.now()}`, 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    const bodies = [
      "store.setPreset('minimal')",
      "store.setPermission('read-only')",
      "store.setSettings({ thinkingView: 'expand' })",
      "store.setResumeHistory(['session-a'])",
    ]
    await Promise.all(
      bodies.map((body, index) =>
        runChild(barrierScript(body), {
          DEFAULTS_DIR: dir,
          WORKER_ID: String(index),
          WORKER_COUNT: String(bodies.length),
        }),
      ),
    )
    const written = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(written.preset, 'minimal')
    assert.equal(written.permission, 'read-only')
    assert.equal(written.settings.thinkingView, 'expand')
    assert.equal(written.futureFlag, true)
    assert.deepEqual(written.resumeHistory, ['session-a'])
  })
})

test('a stopped or slow live lock owner is not preempted across processes', { timeout: 15_000 }, async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'defaults.json')
    writeFileSync(path, JSON.stringify({ futureFlag: true }), 'utf8')
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    assert.ok(holder.pid !== undefined)
    const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
    try {
      const lockPath = `${path}.lock`
      const token = `${holder.pid}:live-holder:${Date.now()}`
      writeFileSync(lockPath, token, 'utf8')
      const old = new Date(Date.now() - 60_000)
      utimesSync(lockPath, old, old)
      const script = `import { join } from 'node:path'
        import { DefaultsStore } from ${JSON.stringify(defaultsModuleUrl)}
        const store = new DefaultsStore({
          path: join(process.env.DEFAULTS_DIR, 'defaults.json'),
          lockTimeoutMs: 250,
          staleLockMs: 1000,
        })
        store.setPreset('ptc')
      `
      const result = await spawnChild(script, { DEFAULTS_DIR: dir })
      assert.notEqual(result.code, 0)
      assert.match(result.stderr, /could not acquire defaults lock/u)
      assert.equal(readFileSync(lockPath, 'utf8'), token)
      const written = JSON.parse(readFileSync(path, 'utf8'))
      assert.equal(written.preset, undefined)
      assert.equal(written.futureFlag, true)
    } finally {
      holder.kill('SIGKILL')
      await exited
    }
  })
})
