import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  BIN_NAME,
  bootstrapArgs,
  isProfileReady,
  type LauncherDeps,
  launchArgs,
  type ProcessResult,
  type ProcessRunner,
  resolveProfilePaths,
  runLauncher,
} from '../src/cli/launcher.js'

const PACKAGE_NAME = 'dsh-jing-tui'
const PROFILE_NAME = 'dsh-jing-tui'
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLI_PATH = join(REPO_ROOT, 'dist', 'cli', 'jing-tui.js')
const PACKAGE_VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string })
  .version
const TEST_VERSION = '9.9.9'

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly mode: string
}

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), 'jing-tui-launcher-'))
}

function writeInstalledManifest(home: string, manifest: Record<string, unknown>): void {
  const installedManifest = resolveProfilePaths({ DSH_HOME: home }).installedManifest
  writeFileSync(installedManifest, JSON.stringify(manifest))
}

function createProfile(home: string, version: string | null = TEST_VERSION): void {
  const profileDir = join(home, 'profiles', PROFILE_NAME)
  const installedDir = join(profileDir, 'node_modules', PACKAGE_NAME)
  mkdirSync(installedDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-dsh-jing-tui' }))
  writeInstalledManifest(home, version === null ? { name: PACKAGE_NAME } : { name: PACKAGE_NAME, version })
}

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error('spawn dsh ENOENT'), { code: 'ENOENT' })
}

function result(overrides: Partial<ProcessResult> = {}): ProcessResult {
  return { code: 0, signal: null, stdout: '', stderr: '', ...overrides }
}

function recorder(handler: (call: RecordedCall) => Promise<ProcessResult> | ProcessResult): {
  calls: RecordedCall[]
  run: ProcessRunner
} {
  const calls: RecordedCall[] = []
  return {
    calls,
    run: async (command, args, mode) => {
      const call = { command, args, mode }
      calls.push(call)
      return await handler(call)
    },
  }
}

function depsFor(home: string, run: ProcessRunner): LauncherDeps & { output: { stdout: string; stderr: string } } {
  const output = { stdout: '', stderr: '' }
  return {
    env: { DSH_HOME: home },
    run,
    stdout: (text) => {
      output.stdout += text
    },
    stderr: (text) => {
      output.stderr += text
    },
    readVersion: () => TEST_VERSION,
    output,
  }
}

test('resolveProfilePaths uses DSH_HOME or the default home directory', () => {
  const custom = resolveProfilePaths({ DSH_HOME: '/tmp/custom-dsh' }, () => '/home/alice')
  assert.equal(custom.home, '/tmp/custom-dsh')
  assert.equal(custom.dir, '/tmp/custom-dsh/profiles/dsh-jing-tui')
  assert.equal(custom.manifest, '/tmp/custom-dsh/profiles/dsh-jing-tui/package.json')
  assert.equal(custom.installedManifest, '/tmp/custom-dsh/profiles/dsh-jing-tui/node_modules/dsh-jing-tui/package.json')

  const fallback = resolveProfilePaths({ DSH_HOME: '' }, () => '/home/alice')
  assert.equal(fallback.home, '/home/alice/.dsh')
  const unset = resolveProfilePaths({}, () => '/home/bob')
  assert.equal(unset.home, '/home/bob/.dsh')
})

test('launch and bootstrap argument builders pin the dedicated profile and preserve arguments', () => {
  assert.deepEqual(launchArgs(['--resume', 's1', '--', '--help']), [
    '--profile',
    PROFILE_NAME,
    '--resume',
    's1',
    '--',
    '--help',
  ])
  assert.deepEqual(bootstrapArgs('dsh-jing-tui@1.2.3'), [
    'plugin',
    '--profile',
    PROFILE_NAME,
    'add',
    'dsh-jing-tui@1.2.3',
  ])
  assert.deepEqual(bootstrapArgs('dsh-jing-tui@1.2.3', true), [
    'plugin',
    '--profile',
    PROFILE_NAME,
    'add',
    '-w',
    'dsh-jing-tui@1.2.3',
  ])
})

test('isProfileReady requires both manifests and a readable matching installed package', () => {
  const home = tempHome()
  try {
    const paths = resolveProfilePaths({ DSH_HOME: home })
    assert.equal(isProfileReady(paths), false)
    createProfile(home)
    assert.equal(isProfileReady(paths), true)

    writeFileSync(paths.installedManifest, 'not json')
    assert.equal(isProfileReady(paths), false)
    writeFileSync(paths.installedManifest, JSON.stringify({ name: 'other-package' }))
    assert.equal(isProfileReady(paths), false)
    writeFileSync(paths.installedManifest, JSON.stringify({ name: PACKAGE_NAME }))
    assert.equal(isProfileReady(paths), true)

    rmSync(paths.manifest, { force: true })
    assert.equal(isProfileReady(paths), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an existing profile boots directly and forwards app arguments and exit code', async () => {
  const home = tempHome()
  try {
    createProfile(home)
    const { calls, run } = recorder(() => result({ code: 7 }))
    const deps = depsFor(home, run)
    const outcome = await runLauncher(['--resume', 's1', '--flag', 'two words', '--', '--help'], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 7 })
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['--profile', PROFILE_NAME, '--resume', 's1', '--flag', 'two words', '--', '--help'],
      mode: 'inherit',
    })
    assert.equal(deps.output.stdout, '')
    assert.equal(deps.output.stderr, '')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a missing profile is initialized with the pinned package version before booting', async () => {
  const home = tempHome()
  try {
    const { calls, run } = recorder((call) => {
      if (call.args[0] === 'plugin') {
        createProfile(home)
        return result()
      }
      return result({ code: 0 })
    })
    const deps = depsFor(home, run)
    const outcome = await runLauncher(['--resume', 'abc'], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 0 })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@9.9.9`],
      mode: 'capture',
    })
    assert.deepEqual(calls[1], {
      command: 'dsh',
      args: ['--profile', PROFILE_NAME, '--resume', 'abc'],
      mode: 'inherit',
    })
    assert.match(deps.output.stdout, /setting up the dsh-jing-tui profile \(dsh-jing-tui@9\.9\.9\)/)
    assert.equal(deps.output.stderr, '')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('bootstrap retries with -w when pnpm refuses the workspace root', async () => {
  const home = tempHome()
  try {
    const { calls, run } = recorder((call) => {
      if (call.args[0] !== 'plugin') return result()
      if (call.args.includes('-w')) {
        createProfile(home)
        return result()
      }
      return result({ code: 1, stderr: 'ERR_PNPM_ADDING_TO_ROOT ...' })
    })
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 0 })
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[0].args, ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@9.9.9`])
    assert.deepEqual(calls[1].args, ['plugin', '--profile', PROFILE_NAME, 'add', '-w', `${PACKAGE_NAME}@9.9.9`])
    assert.deepEqual(calls[2].args, ['--profile', PROFILE_NAME])
    assert.match(deps.output.stdout, /retrying with -w/)
    assert.equal(deps.output.stderr, '')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('bootstrap failure reports the retry command and does not boot', async () => {
  const home = tempHome()
  try {
    const { calls, run } = recorder(() => result({ code: 2, stderr: 'network failed' }))
    const deps = depsFor(home, run)
    const outcome = await runLauncher(['--resume', 's1'], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.equal(calls.length, 1)
    assert.match(deps.output.stderr, /failed to initialize the dsh-jing-tui profile \(exit 2\)/)
    assert.match(deps.output.stderr, /dsh plugin --profile dsh-jing-tui add dsh-jing-tui@9\.9\.9/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('bootstrap success without an installed profile package fails loudly', async () => {
  const home = tempHome()
  try {
    const { calls, run } = recorder(() => result())
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.equal(calls.length, 1)
    assert.match(deps.output.stderr, /reported success, but the dsh-jing-tui profile is still missing/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('missing dsh reports the install command during bootstrap and boot', async () => {
  for (const ready of [false, true]) {
    const home = tempHome()
    try {
      if (ready) createProfile(home)
      const { calls, run } = recorder(() => result({ code: null, error: enoent() }))
      const deps = depsFor(home, run)
      const outcome = await runLauncher([], deps)
      assert.deepEqual(outcome, { kind: 'exit', code: 1 })
      assert.equal(calls.length, 1)
      assert.match(deps.output.stderr, /dsh was not found\. Install DeepSeek Harness first:/)
      assert.match(deps.output.stderr, /npm install -g @deepseek-ai\/dsh/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})

test('unexpected spawn failures are reported with their message', async () => {
  const home = tempHome()
  try {
    createProfile(home)
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const { run } = recorder(() => result({ code: null, error }))
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.match(deps.output.stderr, /could not run dsh: permission denied/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a boot interrupted by a signal is propagated to the launcher outcome', async () => {
  const home = tempHome()
  try {
    createProfile(home)
    const { run } = recorder(() => result({ code: null, signal: 'SIGTERM' }))
    const outcome = await runLauncher([], depsFor(home, run))
    assert.deepEqual(outcome, { kind: 'signal', signal: 'SIGTERM' })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an existing profile with a different installed version is updated before booting', async () => {
  const home = tempHome()
  try {
    createProfile(home, '0.0.1')
    const paths = resolveProfilePaths({ DSH_HOME: home })
    const userPatch = 'dsh-jing-tui:\n  theme: dark\n'
    writeFileSync(join(paths.dir, 'cordis.patch.yml'), userPatch)
    const { calls, run } = recorder((call) => {
      if (call.args[0] === 'plugin') {
        writeInstalledManifest(home, { name: PACKAGE_NAME, version: TEST_VERSION })
        return result()
      }
      return result({ code: 0 })
    })
    const deps = depsFor(home, run)
    const outcome = await runLauncher(['--resume', 's1'], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 0 })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.deepEqual(calls[1], {
      command: 'dsh',
      args: ['--profile', PROFILE_NAME, '--resume', 's1'],
      mode: 'inherit',
    })
    assert.match(deps.output.stdout, /updating the dsh-jing-tui profile \(dsh-jing-tui@9\.9\.9\)/)
    assert.equal(deps.output.stderr, '')
    assert.equal(readFileSync(join(paths.dir, 'cordis.patch.yml'), 'utf8'), userPatch)
    assert.equal(JSON.parse(readFileSync(paths.installedManifest, 'utf8')).version, TEST_VERSION)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an installed package without a readable version is updated before booting', async () => {
  const manifests: Record<string, unknown>[] = [{ name: PACKAGE_NAME }, { name: PACKAGE_NAME, version: 42 }]
  for (const manifest of manifests) {
    const home = tempHome()
    try {
      createProfile(home)
      writeInstalledManifest(home, manifest)
      const { calls, run } = recorder((call) => {
        if (call.args[0] === 'plugin') {
          writeInstalledManifest(home, { name: PACKAGE_NAME, version: TEST_VERSION })
          return result()
        }
        return result({ code: 0 })
      })
      const outcome = await runLauncher([], depsFor(home, run))
      assert.deepEqual(outcome, { kind: 'exit', code: 0 })
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[0], {
        command: 'dsh',
        args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
        mode: 'capture',
      })
      assert.deepEqual(calls[1], {
        command: 'dsh',
        args: ['--profile', PROFILE_NAME],
        mode: 'inherit',
      })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})

test('an update retries with -w when pnpm refuses the workspace root', async () => {
  const home = tempHome()
  try {
    createProfile(home, '0.0.1')
    const { calls, run } = recorder((call) => {
      if (call.args[0] !== 'plugin') return result()
      if (call.args.includes('-w')) {
        writeInstalledManifest(home, { name: PACKAGE_NAME, version: TEST_VERSION })
        return result()
      }
      return result({ code: 1, stderr: 'ERR_PNPM_ADDING_TO_ROOT ...' })
    })
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 0 })
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.deepEqual(calls[1], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', '-w', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.deepEqual(calls[2], {
      command: 'dsh',
      args: ['--profile', PROFILE_NAME],
      mode: 'inherit',
    })
    assert.match(deps.output.stdout, /updating the dsh-jing-tui profile/)
    assert.match(deps.output.stdout, /retrying with -w/)
    assert.equal(deps.output.stderr, '')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('update failure reports the retry command and does not boot', async () => {
  const home = tempHome()
  try {
    createProfile(home, '0.0.1')
    const { calls, run } = recorder(() => result({ code: 2, stderr: 'network failed' }))
    const deps = depsFor(home, run)
    const outcome = await runLauncher(['--resume', 's1'], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.match(deps.output.stderr, /failed to update the dsh-jing-tui profile \(exit 2\)/)
    assert.match(deps.output.stderr, /dsh plugin --profile dsh-jing-tui add dsh-jing-tui@9\.9\.9/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('spawn errors during update fail clearly and do not boot', async () => {
  const permissionError = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  const cases: { error: NodeJS.ErrnoException; patterns: RegExp[] }[] = [
    {
      error: enoent(),
      patterns: [
        /dsh was not found|ENOENT/i,
        /npm install -g @deepseek-ai\/dsh|dsh plugin --profile dsh-jing-tui add dsh-jing-tui@9\.9\.9/,
      ],
    },
    {
      error: permissionError,
      patterns: [/permission denied/i],
    },
  ]
  for (const { error, patterns } of cases) {
    const home = tempHome()
    try {
      createProfile(home, '0.0.1')
      const { calls, run } = recorder(() => result({ code: null, error }))
      const deps = depsFor(home, run)
      const outcome = await runLauncher([], deps)
      assert.deepEqual(outcome, { kind: 'exit', code: 1 })
      assert.equal(calls.length, 1)
      assert.deepEqual(calls[0], {
        command: 'dsh',
        args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
        mode: 'capture',
      })
      assert.match(deps.output.stderr, /dsh-jing-tui|dsh/i)
      for (const pattern of patterns) {
        assert.match(deps.output.stderr, pattern)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})

test('an update that reports success but leaves the old version installed fails without booting', async () => {
  const home = tempHome()
  try {
    createProfile(home, '0.0.1')
    const { calls, run } = recorder(() => result())
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.match(deps.output.stderr, /dsh-jing-tui/)
    assert.match(deps.output.stderr, /9\.9\.9/)
    assert.match(deps.output.stderr, /version|mismatch|still|stale|expected|reported success/i)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an update that reports success but leaves the installed package missing fails without booting', async () => {
  const home = tempHome()
  try {
    createProfile(home, '0.0.1')
    const paths = resolveProfilePaths({ DSH_HOME: home })
    const { calls, run } = recorder((call) => {
      if (call.args[0] === 'plugin') {
        rmSync(paths.installedManifest, { force: true })
        return result()
      }
      return result()
    })
    const deps = depsFor(home, run)
    const outcome = await runLauncher([], deps)
    assert.deepEqual(outcome, { kind: 'exit', code: 1 })
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], {
      command: 'dsh',
      args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
      mode: 'capture',
    })
    assert.match(deps.output.stderr, /dsh-jing-tui/)
    assert.match(deps.output.stderr, /missing|still|9\.9\.9|reported success/i)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('initial setup that reports success but installs the wrong version fails without booting', async () => {
  for (const version of ['0.0.1', null] as const) {
    const home = tempHome()
    try {
      const { calls, run } = recorder((call) => {
        if (call.args[0] === 'plugin') {
          createProfile(home, version)
          return result()
        }
        return result()
      })
      const deps = depsFor(home, run)
      const outcome = await runLauncher([], deps)
      assert.deepEqual(outcome, { kind: 'exit', code: 1 })
      assert.equal(calls.length, 1)
      assert.deepEqual(calls[0], {
        command: 'dsh',
        args: ['plugin', '--profile', PROFILE_NAME, 'add', `${PACKAGE_NAME}@${TEST_VERSION}`],
        mode: 'capture',
      })
      assert.match(deps.output.stderr, /dsh-jing-tui/)
      assert.match(deps.output.stderr, /9\.9\.9/)
      assert.match(deps.output.stderr, /version|missing|mismatch|still|reported success/i)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
})

test('help and version exit without touching dsh or the profile', async () => {
  const deps: LauncherDeps = {
    run: async () => {
      throw new Error('dsh must not run')
    },
    exists: () => {
      throw new Error('profile must not be checked')
    },
    readFile: () => {
      throw new Error('profile must not be read')
    },
    readVersion: () => TEST_VERSION,
  }
  let stdout = ''
  const helpOutcome = await runLauncher(['--help'], {
    ...deps,
    stdout: (text) => {
      stdout += text
    },
  })
  assert.deepEqual(helpOutcome, { kind: 'exit', code: 0 })
  assert.match(stdout, /Usage: jing-tui \[dsh-app-args\.\.\.\]/)
  assert.match(stdout, /dsh --profile dsh-jing-tui \[args\.\.\.\]/)
  assert.match(stdout, /dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>/)
  assert.match(stdout, /-V, --version/)

  let version = ''
  const versionOutcome = await runLauncher(['-V'], {
    ...deps,
    stdout: (text) => {
      version += text
    },
  })
  assert.deepEqual(versionOutcome, { kind: 'exit', code: 0 })
  assert.equal(version, 'jing-tui 9.9.9\n')

  let unknown = ''
  await runLauncher(['--version'], {
    run: deps.run,
    readVersion: () => undefined,
    stdout: (text) => {
      unknown += text
    },
  })
  assert.equal(unknown, 'jing-tui unknown\n')
})

test('the built CLI entry reports help and version', () => {
  const versionRun = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' })
  assert.equal(versionRun.status, 0, versionRun.stderr)
  assert.equal(versionRun.stdout, `jing-tui ${PACKAGE_VERSION}\n`)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /^Usage: jing-tui/u)
})

function fakeDshEnv(): { root: string; home: string; log: string; env: NodeJS.ProcessEnv } {
  const root = tempHome()
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const log = join(root, 'dsh.log')
  mkdirSync(home, { recursive: true })
  mkdirSync(bin, { recursive: true })
  const fakeDsh = join(bin, 'dsh')
  writeFileSync(
    fakeDsh,
    [
      '#!/bin/sh',
      'printf "CALL\\n" >> "$FAKE_DSH_LOG"',
      'for arg in "$@"; do printf "ARG:%s\\n" "$arg" >> "$FAKE_DSH_LOG"; done',
      'if [ "$1" = "plugin" ]; then',
      '  mkdir -p "$FAKE_DSH_HOME/profiles/dsh-jing-tui/node_modules/dsh-jing-tui"',
      '  printf "{}" > "$FAKE_DSH_HOME/profiles/dsh-jing-tui/package.json"',
      '  printf \'{"name":"dsh-jing-tui","version":"%s"}\' "$FAKE_DSH_VERSION" > "$FAKE_DSH_HOME/profiles/dsh-jing-tui/node_modules/dsh-jing-tui/package.json"',
      '  printf "setup complete\\n"',
      '  exit 0',
      'fi',
      'printf "boot %s\\n" "$*"',
      'exit 5',
      '',
    ].join('\n'),
  )
  chmodSync(fakeDsh, 0o755)
  return {
    root,
    home,
    log,
    env: {
      ...process.env,
      DSH_HOME: home,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      FAKE_DSH_HOME: home,
      FAKE_DSH_LOG: log,
      FAKE_DSH_VERSION: PACKAGE_VERSION,
    },
  }
}

test('the built CLI initializes a fake profile and forwards arguments through a real spawn', {
  skip: process.platform === 'win32' ? 'POSIX fake dsh script' : false,
}, () => {
  const { root, env, log } = fakeDshEnv()
  try {
    const launched = spawnSync(process.execPath, [CLI_PATH, '--resume', 'abc', '--patch', '/path with space'], {
      encoding: 'utf8',
      env,
    })
    assert.equal(launched.status, 5, launched.stderr)
    assert.match(launched.stdout, /jing-tui: setting up the dsh-jing-tui profile/)
    assert.match(launched.stdout, /setup complete/)
    assert.match(launched.stdout, /boot --profile dsh-jing-tui --resume abc --patch \/path with space/)
    assert.equal(
      readFileSync(log, 'utf8'),
      [
        'CALL',
        'ARG:plugin',
        'ARG:--profile',
        'ARG:dsh-jing-tui',
        'ARG:add',
        `ARG:dsh-jing-tui@${PACKAGE_VERSION}`,
        'CALL',
        'ARG:--profile',
        'ARG:dsh-jing-tui',
        'ARG:--resume',
        'ARG:abc',
        'ARG:--patch',
        'ARG:/path with space',
        '',
      ].join('\n'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the built CLI updates a profile with a stale installed version through a real spawn', {
  skip: process.platform === 'win32' ? 'POSIX fake dsh script' : false,
}, () => {
  const { root, home, env, log } = fakeDshEnv()
  try {
    createProfile(home, '0.0.1')
    const paths = resolveProfilePaths({ DSH_HOME: home })
    const userPatch = 'dsh-jing-tui:\n  theme: dark\n'
    writeFileSync(join(paths.dir, 'cordis.patch.yml'), userPatch)
    const launched = spawnSync(process.execPath, [CLI_PATH, '--resume', 's2'], {
      encoding: 'utf8',
      env,
    })
    assert.equal(launched.status, 5, launched.stderr)
    assert.match(launched.stdout, /jing-tui: updating the dsh-jing-tui profile/)
    assert.match(launched.stdout, /boot --profile dsh-jing-tui --resume s2/)
    assert.equal(JSON.parse(readFileSync(paths.installedManifest, 'utf8')).version, PACKAGE_VERSION)
    assert.equal(readFileSync(join(paths.dir, 'cordis.patch.yml'), 'utf8'), userPatch)
    assert.equal(
      readFileSync(log, 'utf8'),
      [
        'CALL',
        'ARG:plugin',
        'ARG:--profile',
        'ARG:dsh-jing-tui',
        'ARG:add',
        `ARG:dsh-jing-tui@${PACKAGE_VERSION}`,
        'CALL',
        'ARG:--profile',
        'ARG:dsh-jing-tui',
        'ARG:--resume',
        'ARG:s2',
        '',
      ].join('\n'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the launcher command name matches the exported bin constant', () => {
  assert.equal(BIN_NAME, 'jing-tui')
})
