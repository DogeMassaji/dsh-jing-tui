import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const warningPatterns = [
  /^\(node:\d+\)\s+(?:\[[^\]]+\]\s+)?[A-Za-z]*Warning:/u,
  /\bTAG_RESOLVE_FAILED\b/u,
  /\b(?:YAMLWarning|MaxListenersExceededWarning)\b/u,
  /\bUnhandled\w*/u,
]

/** Lines that mark unexpected runtime warnings in test output. */
export function findUnexpectedWarnings(output: string): string[] {
  return output.split(/\r?\n/u).filter((line) => warningPatterns.some((pattern) => pattern.test(line)))
}

/** Top-level `*.test.ts` files that make up the default offline suite. */
export function defaultTestFiles(directory = 'test'): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(directory, name))
}

export interface RunTestsOptions {
  readonly command?: string
  readonly args?: readonly string[]
  readonly env?: NodeJS.ProcessEnv
  readonly forward?: boolean
}

export async function runTests(files: readonly string[], options: RunTestsOptions = {}): Promise<number> {
  const command = options.command ?? process.execPath
  const args = options.args ?? ['--import', 'tsx', '--test', ...files]
  const child = spawn(command, args, {
    stdio: ['inherit', 'pipe', 'pipe'],
    env: options.env ?? process.env,
  })
  let captured = ''
  const forward = (chunk: Buffer, stream: NodeJS.WriteStream): void => {
    const text = chunk.toString()
    captured += text
    if (options.forward !== false) stream.write(text)
  }
  child.stdout.on('data', (chunk: Buffer) => forward(chunk, process.stdout))
  child.stderr.on('data', (chunk: Buffer) => forward(chunk, process.stderr))
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (value) => resolve(value ?? 1))
  })
  const warnings = findUnexpectedWarnings(captured)
  if (warnings.length > 0) {
    if (options.forward !== false) {
      process.stderr.write(`\nunexpected test warnings:\n${warnings.join('\n')}\n`)
    }
    return code === 0 ? 1 : code
  }
  return code
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const code = await runTests(defaultTestFiles())
  process.exitCode = code
}
