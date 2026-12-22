#!/usr/bin/env node
import { runLauncher } from './launcher.js'

const outcome = await runLauncher(process.argv.slice(2))
if (outcome.kind === 'signal') {
  process.kill(process.pid, outcome.signal)
} else {
  process.exitCode = outcome.code
}
