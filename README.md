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

- Node `>=24.9.0`
- DSH `0.2.2-rc.5`
- Interactive TTY

## Install

### Global command (recommended)

```sh
npm install -g @deepseek-ai/dsh dsh-jing-tui
jing-tui
```

`jing-tui` boots the dedicated `dsh-jing-tui` profile and forwards every argument to `dsh --profile dsh-jing-tui`. On first run it initializes the profile through the DSH plugin manager (requires `pnpm`). `jing-tui --help` and `jing-tui --version` describe the launcher itself.

### Manual profile installation

```sh
mkdir -p ~/.dsh/profiles/dsh-jing-tui
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

Make sure the profile manifest includes both bundles:

```json
"dsh": {
  "profile": {
    "bundles": ["@deepseek-ai/dsh-base", "dsh-jing-tui"]
  }
}
```

For local development, use `"dsh-jing-tui": "link:/absolute/path/to/dsh-jing-tui"` in the profile dependencies.

### Model configuration

Model routing comes from the profile. For example, in `~/.dsh/profiles/dsh-jing-tui/cordis.patch.yml`:

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

Replace provider and model with routes available in your DSH environment. Credentials still use `$DSH_HOME/.credentials.yaml` or environment variables.

## Usage

```sh
jing-tui
```

This is equivalent to `dsh --profile dsh-jing-tui`. Start it from the project directory you want to work in. Preset, permission, and UI settings have global defaults stored in `$DSH_HOME/dsh-jing-tui.defaults.json`; the model default uses DSH's global default model setting. `/help` shows the full shortcut reference.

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
| `esc` | Close overlay or completion; interrupt a running turn; double-press when idle for branching |
| `ctrl+c` | Cancel/clear, or enter exit flow |
| `ctrl+d` | Exit (double-press when input or work is present) |
| `pgup` / `pgdn` | Scroll transcript |
| `alt+h` | Include hidden and ignored files in `@` completion |

Clicking step headers, thinking/tool titles, Todo headers, and Present file rows works with the mouse where the terminal supports it.

### Commands

`/new`, `/resume`, `/model`, `/provider`, `/effort`, `/bg`, `/tree`, `/jobs`, `/team`, `/subagents`, `/parent`, `/permission`, `/preset`, `/settings`, `/rename <title>`, `/compact`, `/help`, `/quit`.

`/` authentication and commands not handled locally are forwarded to DSH; skill invocations such as `/dev` or `/rush` work as normal messages. `/permission`, `/preset`, `/model`, `/provider`, and `/settings` open dock lists; type to filter and use `enter` to apply.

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

Full behavior baseline: [Feature Catalog](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md) · [Visual Style Guide](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/README.md) · [中文文档](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md)

## License

[MIT](LICENSE)
