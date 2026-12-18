import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const warningLine = /^\(node:\d+\)\s+(?:\[[^\]]+\]\s+)?[A-Za-z]*Warning:/mu

/** Lines that mark unexpected runtime warnings in test output. */
export function findUnexpectedWarnings(output: string): string[] {
  return output
    .split(/\r?\n/u)
    .filter((line) => warningLine.test(line) || /UnhandledPromiseRejection/u.test(line))
}

/** Top-level `*.test.ts` files that make up the default offline suite. */
export function defaultTestFiles(directory = 'test'): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(directory, name))
}

export async function runTests(files: readonly string[]): Promise<number> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', ...files], {
    stdio: ['inherit', 'pipe', 'pipe'],
    env: process.env,
  })
  let captured = ''
  const forward = (chunk: Buffer, stream: NodeJS.WriteStream): void => {
    const text = chunk.toString()
    captured += text
    stream.write(text)
  }
  child.stdout.on('data', (chunk: Buffer) => forward(chunk, process.stdout))
  child.stderr.on('data', (chunk: Buffer) => forward(chunk, process.stderr))
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (value) => resolve(value ?? 1))
  })
  const warnings = findUnexpectedWarnings(captured)
  if (warnings.length > 0) {
    process.stderr.write(`\nunexpected test warnings:\n${warnings.join('\n')}\n`)
    return code === 0 ? 1 : code
  }
  return code
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const code = await runTests(defaultTestFiles())
  process.exitCode = code
}
