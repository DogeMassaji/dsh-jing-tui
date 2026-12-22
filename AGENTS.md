# AGENTS.md

## Project

dsh-jing-tui is a TUI project built purely for DSH. Its sole behavioral goal is to follow DSH's plugin architecture; do not introduce standalone product behavior or unnecessary features that deviate from that goal.

## Expectations

- Fully conform to the DSH Cordis plugin paradigm.
- Follow Pi's TUI design philosophy.
- Integrate only with the DSH backend; do not consider other backends such as Claude Code or Codex, while still supporting third-party models.
- Provide i18n.
- `jing-tui` connects to DSH through a separate profile, without polluting existing profiles, and can work concurrently with other TUIs and the web UI.

## Conventions

- Read the relevant modules before making changes.
- Match the existing code style.

## Testing

- Following pi-tui, make external dependencies such as `Terminal`, DSH services, and clocks injectable; keep layout, line wrapping, and status mapping as pure functions or pure rendering. Features must be testable without a real terminal, real model, or network.
- All features must be testable, and tests must actually be written. A feature without tests is not complete and cannot be accepted by only running it manually once.
