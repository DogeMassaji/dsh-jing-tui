# AGENTS.md

## Project

dsh-jing-tui is a TUI project built purely for DSH. Its sole behavioral goal is to follow DSH's plugin architecture; do not introduce standalone product behavior or unnecessary features that deviate from that goal.

## Expectations

- Fully conform to the DSH Cordis plugin paradigm.
- Follow Pi's TUI design philosophy.
- Integrate only with the DSH backend; do not consider other backends such as Claude Code or Codex, while still supporting third-party models.
- Provide i18n.
- `jing-tui` connects to DSH through a separate profile, without polluting existing profiles, and can work concurrently with other TUIs and the web UI.

## Development isolation

The published and development TUI must never share a profile or a DSH runtime:

- `dsh-jing-tui` is the released profile. It must install `dsh-jing-tui` from the npm registry (`dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>`), never `link:` to a local checkout. It is launched by the global `jing-tui` with the `dsh` runtime matching the published package.
- `dsh-jing-tui-dev` is the development profile. It must link the local checkout (`dsh plugin --profile dsh-jing-tui-dev add "$PWD"`), never point at an npm copy. It is launched by `jing-tui-dev` or an explicit versioned command such as `dsh-<version> --profile dsh-jing-tui-dev`.
- Before launching or changing a profile, verify the profile target and the DSH version:
  - `readlink -f "${DSH_HOME:-$HOME/.dsh}/profiles/dsh-jing-tui/node_modules/dsh-jing-tui"` resolves to an npm-installed package, not this checkout;
  - `readlink -f "${DSH_HOME:-$HOME/.dsh}/profiles/dsh-jing-tui-dev/node_modules/dsh-jing-tui"` resolves to this checkout;
  - the `dsh` executable used matches the DSH version the loaded jing-tui package targets (see `package.json` and README). If the default `dsh` is a different version, use the matching `dsh-<version>` binary instead of `dsh`.
- Installing or updating the global `jing-tui` npm package does not migrate an existing profile. Re-run `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` to replace a `link:` dependency; the launcher skips bootstrap when a profile manifest already exists.
- Never point `dsh-jing-tui-dev` at the published package, and never make `dsh-jing-tui` depend on a local checkout. Each profile keeps its own `cordis.patch.yml`; `$DSH_HOME` sessions, workspaces, and credentials stay shared by design.
- When a profile/version problem appears, fix the profile separation and runtime selection first; do not paper over a version mismatch only in code.

## Conventions

- Read the relevant modules before making changes.
- Match the existing code style.

## Testing

- Following pi-tui, make external dependencies such as `Terminal`, DSH services, and clocks injectable; keep layout, line wrapping, and status mapping as pure functions or pure rendering. Features must be testable without a real terminal, real model, or network.
- All features must be testable, and tests must actually be written. A feature without tests is not complete and cannot be accepted by only running it manually once.
