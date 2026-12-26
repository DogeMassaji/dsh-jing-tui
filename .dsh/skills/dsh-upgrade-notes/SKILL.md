---
name: dsh-upgrade-notes
description: Checklist and cautions for upgrading or adapting dsh-jing-tui to a new DSH version, covering baseline sync, upstream host composition, test scope, and real-host verification. Load when upgrading dsh-jing-tui to a different DSH release.
---

# DSH version upgrade notes

Apply these notes when upgrading `dsh-jing-tui` to a new DSH release.

## Checklist

1. Define scope and sync versions from the target release.
   - Use the version-change docs to separate compatibility work from new DSH Web/Desktop features; do not add out-of-scope features by default.
   - Align `package.json` (`engines.node`, all `@deepseek-ai/dsh-*`, `@deepseek-ai/cordis`), `package-lock.json`, CI workflows, README files, and feature catalog.
   - Search both plain and regex-escaped version text (for example workflow tests may contain `/@deepseek-ai\/dsh@0\.2\.2-rc\.5/u`), as well as package names and config keys.
2. Diff upstream host composition, not only preset files.
   - Compare `dsh-web-app/cordis.patch.yml` and `dsh-base/cordis.patch.yml` in the installed target package.
   - Copy companion rows, conditional `disabled` expressions, runtime dependencies, and allowlist/patch validation together. One preset tool may need multiple host rows: for example `tool-cordis` needs both `cordis-host-runner` and `cordis-inspect-providers` (`@deepseek-ai/dsh-tool-cordis/host`).
   - Regenerate built-in presets from upstream `config.plugins` with the target Include YAML dialect and update source-version comments.
3. Keep affected tests and contracts complete before implementation.
   - Trace every changed artifact (manifest/lockfile, patch, workflows, presets, docs) to existing tests and put all affected files in the phase Test scope, including static and opt-in tests.
   - Assert target contracts: `dsh --version` equals the repository target version and the `DSH_TUI_DSH_ROOT` anchor package version; `--dump-config` includes every inserted host and companion row; `pack-check` covers every inserted runtime dependency and allowed subpath.
   - Test commits must land before the implementation commit they enable. If BUILD or REVIEW finds a missing test, change the plan/Test scope first and run a separate test-author action; never land a late test edit after implementation.
4. Verify against the real target host.
   - Use an isolated installed target `dsh` (for example via a temporary `PATH` entry) and matching `DSH_TUI_DSH_ROOT`; do not rely on the default global `dsh`.
   - Run the offline gate and the real contract/smoke tests, and confirm `--dump-config` shows the expected rows.
