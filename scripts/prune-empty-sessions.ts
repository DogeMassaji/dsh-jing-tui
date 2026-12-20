#!/usr/bin/env node
/** Entry point for `npm run prune`; all logic lives in the type-checked adapter. */
import { runPrune } from '../src/adapters/platform/prune-cli.js'

process.exitCode = await runPrune(process.argv.slice(2))
