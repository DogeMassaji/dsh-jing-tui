# 14. Compatibility, Robustness, and Maintenance

[← Back to index](README.md)

- **Runtime environment**: Node `^24.22.3 || >=26.13.1` (verified environment `v24.22.3`); DSH `0.2.3-alpha.3` (verified version; re-check host interfaces and preset data after upgrades); requires an interactive TTY.
- **Installation isolation**: the TUI is an independent bundle; using a dedicated `dsh-jing-tui` profile is recommended; uninstalling only requires removing it from profile dependencies and `dsh.profile.bundles`, without modifying DSH source or leaving patches behind. The global `jing-tui` launcher is an independent npm bin removed separately with `npm uninstall -g dsh-jing-tui`; profile initialization and version synchronization only call DSH's plugin manager and preserve the profile's user `cordis.patch.yml`.
- **Shared data**: sessions, workspace registry, and file search services are shared with DSH Web, etc.; `/bg` workspace changes (rename, register, remove, archive, pin) are reflected in the same workspace data.
- **Persistence**:
  - Preset/permission defaults, four `settings`, and `/resume` visit history (session ids only, up to 20 entries) are stored in `$DSH_HOME/dsh-jing-tui.defaults.json`; cross-process safe read-merge-write preserves unknown top-level/nested fields, and concurrent writes to the same field use last-writer-wins;
  - Model + effort global defaults are saved through the DSH global default model setting;
  - Write failures only show hints or log, and do not block session operations or exit.
- **Optional capability degradation**: the only hard startup gates are `agents` and `agentLoop`; missing any other services do not block startup and still enter a usable session:
  - Command service unavailable: only local commands are available, with a hint;
  - Session query service unavailable: only live events/empty history are displayed, and `/resume` hints that history is unavailable;
  - Workspace registry unavailable: `/bg` workspace becomes read-only directory aggregation;
  - File search unavailable: `@` completion shows a diagnostic and hints to enter paths manually; input can still be sent normally;
  - Model catalog unavailable: `/model` and `/effort` show catalog unavailable hints;
  - Session title service unavailable: `/rename` is disabled with a reason;
  - Tool registry unavailable: tool cards fall back to generic;
  - Token metering/cache unavailable: context usage shows `--` and list metadata falls back;
  - Agent presets unavailable: `/preset` hints unavailable, and the session continues with the available default preset;
  - Background jobs/subagents/team services or control plane missing: the corresponding tabs/control keys degrade and show hints, without faking success;
  - Attachment service unavailable: clipboard images fall back to temporary file paths, and paths can still be entered manually;
  - Provider settings/credentials/authorization services incomplete: corresponding management actions are disabled with reasons, while the list remains viewable;
  - Permission catalog unavailable: `/permission` falls back to the DSH remote command.
- **Image capabilities**:
  - Terminals supporting the Kitty graphics protocol can inline-display images in user messages and tool results, and show thumbnails of pending images when the attachment bar is focused;
  - Other terminals fall back to `[Image: …]` text placeholders;
  - Clipboard reading tries Wayland / X11 / native clipboard by platform, and bitmaps are automatically converted to acceptable formats; unsupported formats or read failures show error hints.
- **Copy and colors**:
  - `[copy]` and drag-selection copy use the system clipboard (including OSC 52); failure only shows `Copy failed` without affecting the session;
  - The theme selects truecolor or 256 colors according to terminal capability; color is only auxiliary, and all states are expressed simultaneously by symbols, text, and position.
- **Text and layout safety**: all external strings from sessions, tools, models, filesystems, and settings are sanitized for newlines, control characters, and dangerous escapes before rendering (including dynamic fields in approval/question/selection/model overlays); image lines accept only trusted, structurally valid protocol lines; content never overflows or breaks adjacent lines at any width.
- **Long sessions and streaming**: on restore/switch the old view is retained, history is folded in chunks with event-loop yields between chunks, and only the final page is committed; streaming drafts and running cards update locally, idle causes no repaint, ensuring scrolling, input, and streaming output stay responsive in long sessions.
- **Bundled maintenance script**: `npm run prune` scans and cleans historical empty sessions by current directory or all workspaces (dry-run by default, `--yes` executes; `--cwd <path>` and `--all` optional), provided only with the repository.
- **Maintenance verification**: the default gate runs offline (typecheck/lint/format/architecture/packaging/tests); real DSH contract and temporary profile/PTY smoke tests are explicit opt-in, not part of default tests and do not modify real profiles; locally run via `npm run test:contract`/`npm run test:smoke`, and CI runs them on push/pull_request (and manual triggers) via `.github/workflows/smoke.yml`; upgrade and supported version ranges are described in the architecture and maintenance summary below and in the README. User-visible behavior is described in the sections above and does not change due to maintenance verification methods.

---
