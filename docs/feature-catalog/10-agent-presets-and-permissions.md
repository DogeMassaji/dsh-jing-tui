# 10. Agent Presets and Permissions

[← Back to index](README.md)

## 10.1 `/preset`: Agent Presets

- Four built-in DSH presets:
  - `standard` — Standard mode (general coding, files and search, terminal, tool calls);
  - `ptc` — PTC mode (emphasizes batch tool calls on top of Standard capabilities and filters/organizes results);
  - `minimal` — Minimal mode (terminal, image reading, and context compaction only, useful for testing and comparing basic behavior);
  - `cordis` — Creator mode (customize DSH through conversation, writing plugins or composing tools and prompts).
- New sessions use the global default preset, initially `standard`; in the `/preset` list `Shift+Enter` sets a preset as the global default (written to `$DSH_HOME/dsh-jing-tui.defaults.json`) without changing the current session.
- `/preset` without arguments opens the `Agent preset` list:
  - Supports typing to filter; each row shows `id — name`; the preset in use by the current session is marked `[current]`, and the global default item is marked `(default)`;
  - `↑` / `↓` / `PgUp` / `PgDn` select, `Enter` switches the current session, `Shift+Enter` sets as default, `Esc` cancels;
  - Presets that fail to assemble can still be focused with the cursor, with the reason shown in the bottom hint area, but `Enter` cannot confirm switching;
  - Unparseable preset directories are listed as `skipped: <id>` diagnostic rows with the reason and cannot be selected;
  - When the list is empty or the preset service is unavailable, a hint is shown.
- Switching restrictions: the current session's preset can only be switched before the session's first turn starts; once the conversation has started the list is still viewable and the cursor can move, and `Shift+Enter` can still change the default, but `Enter` switching is rejected with `This session has already started; run /new before switching presets.`. Run `/new` first and then switch to apply.
- `/preset <id>` with an argument switches the current session directly by id, still subject to the "before the first turn" restriction; an unknown id lists the available ids.
- User-defined presets:
  - Placed in `$DSH_HOME/.agent-presets/<id>/` (default `~/.dsh/.agent-presets/<id>/`), where `id` may contain only lowercase letters, digits, and hyphens;
  - The directory requires `preset.yml` (display metadata, may contain `name` / `description` / `order`) and `agent.cordis.yml` (a top-level Cordis plugin entry list, one plugin declared per line, may use host-supported YAML expressions such as `!!js`);
  - When a user directory has the same id as a built-in preset, the user version overrides the built-in version (for example, `standard` can be overridden);
  - Missing files, invalid ids, invalid YAML, non-list `agent.cordis.yml`, etc. are reported as diagnostic rows in the list without affecting other presets;
  - Expressions in user presets are executed according to the local configuration trust model; only trusted files should be placed there.
- When starting or resuming a session, assembly prefers the Agent preset recorded in the session; if the recorded preset is unavailable, it falls back to the current default with a fallback hint; if the saved default preset is unavailable, it falls back to the deployment default. The right side of the status bar's first line `permission · preset` shows the preset id actually assembled for the current session.

## 10.2 `/permission`: Permission Presets

- The permission preset catalog is published by the DSH permission service; each preset is a named combination of sandbox mode and approval policy; the TUI only reads and switches, without hard-coding the catalog.
- `/permission` without arguments opens the `Permission preset` list:
  - Supports typing to filter; each row shows the preset id (`id — name` when the name differs) and optional description;
  - The current session value is marked `[current]`, the global default item is marked `(default)`; the initial default is `workspace-write`;
  - `↑` / `↓` / `PgUp` / `PgDn` select, `Enter` applies, `Shift+Enter` sets as the global default (without changing the current session), `Esc` cancels;
  - Setting as default writes `$DSH_HOME/dsh-jing-tui.defaults.json`, and new sessions apply that default permission automatically.
- Selecting the experimental `auto` requires an additional risk confirmation overlay explaining:
  - Runs without a sandbox, with the same model reviewing whether to allow each tool call before it runs;
  - Rejected calls still ask the user;
  - It is an experimental capability that may wrongly allow or wrongly deny, and consumes extra tokens;
  - It is applied only when `Enable auto review` is chosen; choosing cancel or pressing `Esc` does not take effect.
- `auto` can only be used for the current session and cannot be set as the global default; attempting `Shift+Enter` to set it as default shows `Auto review is current-session only; it cannot be the default.`.
- Applying `danger-full-access` does not show a risk confirmation (the list and status bar indicate full access with the warning color).
- `/permission <id>` with an argument switches and applies directly without in-list confirmation; an unknown id lists the available presets.
- When the permission service or permission catalog is missing, `/permission` falls back to handing the request to DSH's remote `/permission` command, keeping availability consistent with the deployment; a switching failure shows an error notice and does not change the current permission.

## 10.3 Global Defaults

- Three types of selections have global defaults:
  - **Agent preset**: initially `standard`; changed with `Shift+Enter` in the `/preset` list; new sessions assemble per the default;
  - **Permission preset**: initially `workspace-write`; changed with `Shift+Enter` in the `/permission` list; new sessions apply per the default;
  - **Model + effort**: no initial default; once first selected in `/model`, `/provider`'s "Choose model", or `/effort`, it is written to the DSH global default model, and subsequent model selectors and effort steps show `(default)`; it can be selected again later to override.
- Meaning of markers in lists: `[current]` indicates the currently effective value for the current session, `(default)` indicates the global default value, and `·` is only a separator; the two may differ.
- Preset and permission defaults, UI settings, and `/resume` history are all saved in the same `$DSH_HOME/dsh-jing-tui.defaults.json` (default `~/.dsh/dsh-jing-tui.defaults.json`); if the file is missing, corrupted, or has invalid fields, each item falls back to its initial value without blocking startup; writes preserve unknown top-level fields in the file and unknown subfields within `settings`.
- This file is shared by multiple TUI processes: writes acquire a cross-process file lock, re-read inside the lock and merge by field, then atomically replace via a unique temporary file; concurrent writes to different fields are preserved, and concurrent writes to the same field converge with the last lock acquirer winning; lock timeouts/stale locks (including crash remnants) recover in bounded time without permanently hanging; write failures only show hints or log and do not block the session or exit.

---

