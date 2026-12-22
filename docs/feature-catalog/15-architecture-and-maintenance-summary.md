# 15. Architecture and Maintenance Summary

[← Back to index](README.md)

## 15.1 Layering and Dependency Direction

```text
src/
├─ index.ts                 Cordis entry: name, Config schema, apply
├─ plugin/                  sole composition root, lifecycle, terminal/stderr ownership, preset-host
├─ adapters/
│  ├─ dsh/                  DSH service/event adaptation, ownership and transactions, Provider Gateway
│  └─ platform/             system boundaries: files, preferences, clipboard, images, git, prune, etc.
├─ app/                     controllers, session coordination, overlay host, presentation state store
├─ core/                    pure TypeScript: DTOs, rules, narrow ports
├─ ui/                      pi-tui components, rendering primitives, pi-tui compat layer, theme
├─ i18n/                    typed message catalog
└─ cli/                     `jing-tui` launcher: profile bootstrap and DSH argument/exit-code forwarding
```

Dependency direction is statically enforced by `npm run arch:check`: `core` has no I/O or third-party dependencies; `ui` does not depend on DSH/Cordis/Node I/O/app/adapters; `adapters/dsh` does not depend on ui/i18n/pi-tui; `app` does not directly touch DSH/Cordis/Node I/O; `cli` only depends on Node builtins, its own files, and version metadata, and spawns DSH instead of importing it; the real terminal and stderr wrapper exist only in `plugin/terminal-host.ts`. Adapter factory entry points may accept a Cordis `Context`, but must immediately narrow it to a minimal service-source interface.

## 15.2 Key Ownership

- **Plugin process lifecycle**: `Lifecycle` owns the `mounting → waitingCore → opening → ready → stopping → disposed`/`failed` phases, a single 10-second startup budget, and idempotent `shutdown`. A new activation in the same process waits for the old generation to release sessions and the terminal before installing its own terminal and stderr wrapper; terminal/stderr leases can only be restored by the current owner, and acquiring an overlapping lease stops the old terminal first.
- **Session ownership**: `DshSessionHost` manages current, parked, and outstanding prepared handles, as well as the `disposed` generation. Only owned handles are cancelled/disposed; `SessionAdapter.shutdown()` on a borrowed session only detaches and does not affect other clients. `dispose()` first releases outstanding handles, prohibits late rollbacks from parking again, and late-created handles take the final dispose+reclaim path. Workspace attach is a bounded background task controlled per session by generation/AbortController, and does not block prepare/commit/shutdown; late results after timeout, cancellation, or disposal do not establish membership, and completed late attaches are detached.
- **Session switching and presentation**: `SessionCoordinator` serializes startup/switch/new/resume/fork transactions; hydration folds in chunks and yields the event loop between chunks; `emitHydrationFrames=false` only suppresses intermediate publishing, and on commit performs a single `reset` and shows the final page. `SessionPresentationStore` owns transcript/draft/status/pending/local overlay and bounded caches. Aborting approval/question also closes the overlay and advances from the broker queue, avoiding head-of-line blocking.
- **Provider transactions**: `core/provider/plan.ts` defines the pure Plan and `ProviderGateway`; the adapter `applyPlan` handles credential reading, writing, rollback, and settings mutate. Rollback verifies before overwriting that the current value is still the value written by this transaction, otherwise reports `credentialMaybeChanged`; each Apply/Authorization attempts maintains the set of known secrets and sanitizes uniformly, clearing it when finished. Authorization and Apply support abort; sign-out re-checks live flow status, first cancels all in-flight flows then waits uniformly, and returns per-record results/failure information.
- **Interaction and terminal safety**: external clipboard text is first sanitized of ESC/C0/C1 control sequences before entering the editor; Modal's private cursor marker is retained only on trusted rendered lines, and external fields are sanitized as untrusted text; image lines rely on an unpredictable nonce injected by the composition root. `DialogHost` is the sole owner of overlay Promises and also executes dispose when constructing a view fails.
- **Platform boundaries**: when Windows cannot detect the writer lock, automatic reclamation conservatively retains it as `lock-unknown`; POSIX prune re-verifies locks and paths in the quarantine area and handles crash remnants in the quarantine area; preferences locks verify holder liveness and retain cross-process read-merge-write and no-write-if-unchanged; the prune CLI returns a non-zero exit code when real failures occur.
- **Maintenance and engineering**: `pack:check` only allows `preset-host` to dynamically resolve explicitly listed host packages/`js-yaml`, and actually resolves them in a minimal-dependency environment; CI runs the offline gate, and real DSH contract and profile/PTY smoke tests also have automated workflow entry points. Regarding signals, normal exit/`Ctrl+C`/plugin unload/host effect exit restore the terminal, with pi-tui also having an `exit` fallback; OS `SIGINT`/`SIGTERM` paths have not been separately tested and are not claimed to have completed signal restoration verification.

## 15.3 Verification Entry Points

Default gate: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run arch:check`, `npm run pack:check`, `npm test`. Real host entry points: `npm run test:contract`, `npm run test:smoke`, `npm run test:live`, `npm run test:bench` (all opt-in on demand / L6).

## 15.4 Upgrade and Compatibility

| Component | Declared/Verified Range | Notes |
|---|---|---|
| Node | `package.json` `engines.node` = `>=24.9.0`; verified `v24.22.3` | The lower bound follows the host DSH's `engines`; CI pins `24.22.3` |
| DSH | `0.2.2-rc.5` (verified) | Host package versions are locked in `devDependencies`; real contract and profile/PTY smoke tests are recorded against this version |
| pi-tui | `1.6.1` (verified, pinned version) | Private protocols/methods are centralized in `src/ui/runtime/pi-tui-compat.ts` |
| npm | `12.2.3` (verified) | `npm ci` reproduces dependencies |

- **DSH upgrade**: sync `engines` and `devDependencies` versions and update the lockfile; regenerate `presets/{standard,ptc,minimal,cordis}/agent.cordis.yml` per §15.5; verify the bundle lines in `cordis.patch.yml` and the `preset-host` dynamic resolution modules; verify optional capabilities (including falling back to `observeSession` exact reads when `presetForSession` is missing) still degrade per the capability matrix; run the default gate and opt-in real contract/PTY smoke tests; only declare version combinations actually verified, and sync the README, this file, and `visual-style-guide/README.md` (if visual changes are involved).
- **pi-tui upgrade**: keep an exact version and a single copy, add no private subpath imports; private protocols/methods are allowed only in `src/ui/runtime/pi-tui-compat.ts`; run compat-layer contract tests and the full gate first, then locate private API changes by failures, and when upstream provides public APIs prefer replacing and deleting the corresponding private dependency.
- Release notes, the README, and this file only state Node/DSH/pi-tui combinations that have been **actually verified**; `test:contract`/`test:smoke` are explicitly skipped by default, do not access the network, and do not start real terminals or profiles, and when enabled fail clearly if prerequisite tools or build artifacts are missing.

## 15.5 Upstream Preset Data Sync

`presets/<id>/agent.cordis.yml` is extracted verbatim from `config.plugins` in `dsh-web-app/presets/<id>.patch.yml` of the local DSH installation (current target DSH `0.2.2-rc.5`). After upgrading DSH, regenerate it and review the diff:

```sh
INST="$(npm root -g)/@deepseek-ai/dsh" node --input-type=module -e '
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
const require = createRequire(process.env.INST + "/package.json")
const yaml = await import(require.resolve("js-yaml"))
const { entryListSchema } = await import(require.resolve("@deepseek-ai/cordis-plugin-include"))
const id = process.argv[1]
const patch = yaml.load(readFileSync(`${process.env.INST}/node_modules/@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`, "utf8"), { schema: entryListSchema })
process.stdout.write(yaml.dump(patch[0].insert[0].config.plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 }))
' standard
```

Write the output over `presets/standard/agent.cordis.yml` (keeping the source comment at the top), then repeat for `ptc` / `minimal` / `cordis`. English names and descriptions in `preset.yml` come from entries such as `presetStandardName` in `dsh-client-ui-agent-preset/src/client/locales.ts`. After verifying, run `npm run typecheck && npm test`.
