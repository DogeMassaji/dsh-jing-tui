# dsh-jing-tui

[中文](README.zh-CN.md)

Terminal UI for DeepSeek Harness.

A full-screen terminal frontend for DSH: chat with agents, review tool calls, handle approvals and questions, manage sessions, providers, presets, and background work. It connects only to the DSH backend and runs in a dedicated profile alongside DSH Web and other clients.

## Features

- Full-screen interface with tool cards, thinking blocks, Todo/Present blocks, and a jump-to-latest overlay
- Session management: `/new`, `/resume`, `/tree`, `/fork`, and background views (`/bg`, `/jobs`, `/subagents`, `/team`)
- Model and provider management: `/model`, `/effort`, `/provider`, `/login`, `/logout`
- Agent presets (Standard / PTC / Minimal / Creator) and permission presets
- `@` file completion, image attachments from the clipboard, syntax highlighting for 12 languages plus diff
- English UI with i18n message catalogs

## Requirements

- Node `^24.22.3 || >=26.13.1`
- DSH `0.2.3-alpha.3`
- Interactive TTY

## Install

The verified DSH version is `0.2.3-alpha.3`. To avoid accidental DSH upgrades breaking the host interface, pin that version in the install command for now.

### Global command (recommended)

```sh
npm install -g @deepseek-ai/dsh@0.2.3-alpha.3 dsh-jing-tui
jing-tui
```

`jing-tui` boots the dedicated `dsh-jing-tui` profile and forwards every argument to `dsh --profile dsh-jing-tui`. On first run it initializes the profile automatically through the DSH plugin manager (`dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>`); this requires `dsh` on `PATH` and `pnpm` for the first-run setup. After updating the global `dsh-jing-tui` npm package, starting `jing-tui` once automatically synchronizes the existing profile package to the launcher version without a manual `dsh plugin` command and without changing the profile's user `cordis.patch.yml`. No manual profile creation or manifest editing is needed. `jing-tui --help` and `jing-tui --version` describe the launcher itself.

### Manual profile installation (optional)

You only need this when launching `dsh --profile dsh-jing-tui` directly without the `jing-tui` launcher, or when automatic setup or update fails:

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

On first use, `dsh plugin` creates the profile with `@deepseek-ai/dsh-base` as its initial bundle and appends `dsh-jing-tui` to `dsh.profile.bundles` because the package declares a `dsh.bundle` layer. The resulting profile manifest should contain:

```json
"dsh": {
  "profile": {
    "bundles": ["@deepseek-ai/dsh-base", "dsh-jing-tui"]
  }
}
```

For local development, use a separate linked profile; see [Dev and published profiles](#dev-and-published-profiles).

### Profiles

A DSH profile is a directory `$DSH_HOME/profiles/<name>/` (`$DSH_HOME` defaults to `~/.dsh`) containing `package.json` (`dsh.profile.bundles` plus bundle dependencies), `node_modules`, and `cordis.patch.yml` (profile-local configuration). `dsh --profile <name>` boots that profile, and `dsh plugin --profile <name> add <package>` creates or updates it. Sessions, workspaces, credentials, and TUI UI defaults live under `$DSH_HOME` and are shared by all profiles; each profile's `cordis.patch.yml` is independent.

This project uses two profiles: `dsh-jing-tui` (published npm package, launched by `jing-tui`) and `dsh-jing-tui-dev` (linked local checkout, launched by `dsh --profile dsh-jing-tui-dev` or `jing-tui-dev`).

### Model configuration

`dsh-base` supplies the default model route `deepseek-official / deepseek-flash`, which uses `DEEPSEEK_API_KEY` (from the environment or the credential stored in `$DSH_HOME/.credentials.yaml`). Installing and starting the TUI does not require editing model YAML; with credentials configured, it works as-is.

To use a DeepSeek account sign-in (`deepseek-account`), a third-party provider, or a custom gateway, run the TUI and use `/provider` to configure providers and credentials, then `/model` to choose the model and reasoning effort. DSH saves that choice to the current profile's `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (`dsh-jing-tui` or `dsh-jing-tui-dev`) as the default for new sessions. You can also edit that file before launch, for example:

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

Replace provider and model with routes available in your DSH environment. Credentials still use `$DSH_HOME/.credentials.yaml` or environment variables.

`jing-tui` uses a dedicated profile: model, provider, and UI settings from the Web profile are not inherited; `$DSH_HOME/.credentials.yaml`, environment variables, sessions, and workspaces are shared. To share a setting across all profiles, write it to the home-level `$DSH_HOME/cordis.patch.yml`.

## Usage

```sh
jing-tui
```

This is equivalent to `dsh --profile dsh-jing-tui`. Start it from the project directory you want to work in. Preset, permission, and UI settings have global defaults stored in `$DSH_HOME/dsh-jing-tui.defaults.json`; the model default comes from the current profile's DSH default-model setting. `/help` shows the full shortcut reference.

### Common shortcuts

| Key | Action |
|---|---|
| `enter` | Send |
| `ctrl+j` | Insert newline |
| `ctrl+v` | Paste clipboard image, file path, or text |
| `tab` / `shift+tab` | Switch sessions when the editor is empty; otherwise completion or attachment navigation |
| `ctrl+t` / `ctrl+o` | Toggle thinking / tool output |
| `ctrl+e` / `ctrl+l` | Toggle current turn steps / all Todo blocks |
| `ctrl+end` | Jump to latest and resume following |
| `esc` | Close overlay or completion; cancel the newest pending message first; interrupt a running turn; double-press when idle for branching |
| `ctrl+c` | Cancel/clear, or enter exit flow |
| `ctrl+d` | Exit (double-press when input or work is present) |
| `pgup` / `pgdn` | Scroll transcript |
| `alt+h` | Include hidden and ignored files in `@` completion |

Clicking step headers, thinking/tool titles, Todo headers, and Present file rows works with the mouse where the terminal supports it.

### Commands

`/new`, `/resume`, `/model`, `/provider`, `/effort`, `/bg`, `/tree`, `/jobs`, `/team`, `/subagents`, `/parent`, `/permission`, `/preset`, `/settings`, `/rename <title>`, `/compact`, `/help`, `/quit`.

`/` lines not handled locally are forwarded to DSH as ordinary messages, including skill invocations written as `/skill-name`. `/permission`, `/preset`, `/model`, `/provider`, and `/settings` open dock lists; type to filter and use `enter` to apply.

### Presets, completion, and highlighting

- Built-in Agent presets: `standard`, `ptc`, `minimal`, `cordis`. Custom presets live in `$DSH_HOME/.agent-presets/<id>/`.
- Type `@` for file completion; `alt+h` toggles hidden and ignored paths.
- Fenced code blocks are highlighted for TypeScript, JavaScript, JSON, Python, Go, Rust, Bash, SQL, Markdown, YAML, HTML, CSS, and diff.

## Uninstall

```sh
npm uninstall -g dsh-jing-tui
```

Also remove `dsh-jing-tui` from the profile's dependencies and from `dsh.profile.bundles`. The TUI does not modify DSH source and leaves no patches behind.

## Development

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run lint
npm run format:check
npm run arch:check
npm run pack:check
```

Default tests run offline with fake terminals and DSH services. Real DSH contract and PTY smoke tests are opt-in via `npm run test:contract` and `npm run test:smoke`.

### Dev and published profiles

The development profile is self-contained and does not require the published package. Prerequisites: Node `^24.22.3 || >=26.13.1`, and `dsh` `0.2.3-alpha.3` plus `pnpm` on `PATH` (`npm install -g @deepseek-ai/dsh@0.2.3-alpha.3 pnpm` if needed). Run the commands below from the repository root.

#### Development profile

```sh
npm ci
npm run build
dsh plugin --profile dsh-jing-tui-dev add "$PWD"
cp examples/dev-profile.cordis.patch.yml "${DSH_HOME:-$HOME/.dsh}/profiles/dsh-jing-tui-dev/cordis.patch.yml"
```

The template sets the default model route for new sessions. Edit the copied `cordis.patch.yml` to match providers and models available in your DSH environment, or configure them inside the TUI with `/provider` and `/model` (see [Model configuration](#model-configuration)).

Launch the development build directly:

```sh
dsh --profile dsh-jing-tui-dev
```

Or create a `jing-tui-dev` wrapper command once (requires `$HOME/.local/bin` on `PATH`):

```sh
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/jing-tui-dev" <<'EOF'
#!/bin/sh
exec dsh --profile dsh-jing-tui-dev "$@"
EOF
chmod +x "$HOME/.local/bin/jing-tui-dev"
jing-tui-dev
```

Run `npm run build` after source changes; the linked profile loads `dist/`. The development profile shares sessions, workspaces, credentials, and UI defaults under `$DSH_HOME` with other profiles, while its `cordis.patch.yml` is independent.

#### Published profile (optional)

To run the published npm package alongside the development profile:

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

The global `jing-tui` launcher also initializes this profile on first run, and after the global npm package is updated it automatically synchronizes the existing profile package to the launcher version on the next start without changing the profile's user `cordis.patch.yml`. Running `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` manually is optional and only needed for recovery or installation without the launcher.

Full behavior baseline: [Feature Catalog](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md) · [Visual Style Guide](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/README.md) · [中文文档](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md)

## License

[MITNC-1.0 (MIT + NO CLAUDE)](LICENSE)
