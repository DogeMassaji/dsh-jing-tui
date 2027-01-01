# 1. Runtime Modes and Startup

[← Back to index](README.md)

## 1.1 Integration

- Integrates into a profile as a DSH bundle / Cordis plugin and starts through DSH; using a dedicated `dsh-jing-tui` profile alongside DSH Web or other TUIs is recommended.
- Ships a global `jing-tui` command (`package.json` `bin`) equivalent to `dsh --profile dsh-jing-tui`; every argument other than the launcher's own `--help` / `--version` is forwarded to `dsh --profile dsh-jing-tui`. On first run, a missing or incomplete dedicated profile is initialized through `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` (requires `pnpm`), then booted. On later starts, if the installed `dsh-jing-tui` version differs from the launcher version or is unreadable, the launcher runs the same plugin-manager command before booting to synchronize the profile package while preserving the profile's user `cordis.patch.yml`; matching versions boot directly without running the plugin manager. `--help` / `--version` only describe the launcher and do not initialize or boot anything.
- Model routing, session storage, credentials, and workspace data all come from the DSH profile; the TUI itself only stores a small number of UI preferences and preset/permission defaults.
- All UI copy is in English, and every visible string comes from the i18n message catalog.
- Startup requires an interactive TTY; in non-TTY environments it reports an error and exits directly instead of entering a blank UI.

## 1.2 Startup Flow

1. First enters the fullscreen alternate screen and renders the UI shell; the input box temporarily disables submission, and the status line above the editor shows `DSH starting…`.
2. Waits until all core capabilities required by DSH (`agents`, `agentLoop`) are ready and opens the initial session; during this period keystrokes still enter and are retained in the editor (typeahead), but no messages are sent and no commands are executed, and App-level shortcuts do not take effect; the startup budget has a single 10-second deadline counted from plugin entry.
3. Once ready, input is enabled and the status line shows `DSH started.`, which stays fixed for about 2 seconds and then disappears.
4. If startup fails, the status line shows `DSH failed to start` and idle shortcuts are not displayed; in paths where the App can retry, `DSH starting…` is shown again when a retry starts.
5. If core capabilities do not become ready within 10 seconds, the missing items are listed and the process exits with a non-zero exit code; it does not leave a half-usable input UI.
6. On normal exit, confirmed `Ctrl+C` / `Ctrl+D` exit, or plugin unload, the main screen, cursor, and terminal state are all restored. Process-level signals (`SIGINT`/`SIGTERM`) and abnormal exits trigger unload through the DSH host effect/exit flow, and pi-tui also has its own `exit` fallback; current default tests and PTY smoke tests have only actually exercised terminal `Ctrl+C`, while OS signal paths have not been separately verified and are not claimed as guaranteed here.
7. While in fullscreen, logs the host writes to stderr are redirected to `$DSH_HOME/logs/dsh-jing-tui.log` (default `~/.dsh/logs/dsh-jing-tui.log`) to avoid logs tearing the screen; the log file rotates by size and restricts permissions.

## 1.3 Startup Session and Startup Parameters

- Immediately creates and enters a real session after startup; the initial session's `cwd` defaults to the directory where startup occurred, or `cwd` can be specified by configuration.
- `jing-tui` forwards all application arguments to `dsh --profile dsh-jing-tui` unchanged, so profile launch parameters and configuration semantics are the same as booting the profile with `dsh` directly.
- When configuration provides `sessionId`, startup attaches to that running session or resumes that session from disk.
- The initial session's status bar, Agent preset, skill catalog, and `@` file completion are all based on this real session; there is no "draft page without a created session".
- Newly created or started sessions are registered to the registered workspace corresponding to their `cwd` whenever possible; if the workspace service arrives late, registration is retried; registration failure only displays a warning notice and does not affect session usability.

## 1.4 Startup Banner

- Each process displays the startup banner only once at the top of the transcript; `/new`, `/resume`, and session switches do not display it again.
- On the left is a 13×3 two-color pixel-style Jing logo (shown only when width is sufficient); on the right, in order:
  - `dsh-jing-tui v{this package's version} · DSH v{host version}` (displays `DSH --` when the host version cannot be read)
  - `Terminal UI for DeepSeek Harness.`
- When width is insufficient to display the logo side by side, the logo is hidden, and the version and description occupy the full line and wrap to the available width; the banner is not written to session records.

## 1.5 Terminal Presentation Basics

- The UI uses a dark color theme, using truecolor or 256 colors depending on terminal capabilities.
- The minimum usable size is 80×24, with 120×40 as the common size; on terminal resize all regions reflow while preserving focus and input contents.
- Width is calculated in terminal display columns rather than character count: CJK, emoji, combining characters, and wide characters all wrap and truncate correctly; overly wide text ends with `…`, and no line exceeds the terminal width.
- Before display, external text (session titles, tool output, error messages, workspace names, paths, model names, etc.) has newlines, tabs, and control sequences that could interfere with the terminal removed, retaining only normal SGR styles and trusted inline image lines.

---
