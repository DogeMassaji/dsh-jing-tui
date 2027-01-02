# 11. Settings (`/settings`)

[← Back to index](README.md)

`/settings` opens the `Settings` overlay, providing four local preference settings, all applied immediately on change and persisted to the `settings` field of the defaults file:

| Setting | Options | Default | Effect |
|---|---|---|---|
| `steps view` | `after turn` / `always fold` / `always show` | `after turn` | Display policy for tool and thinking steps within a turn, see §3.6 |
| `thinking view` | `fold` / `expand` | `fold` | Whether thinking body text is collapsed or expanded by default |
| `tools view` | `fold` / `expand` | `fold` | Whether tool body text is collapsed or expanded by default |
| `send while running` | `interject` / `queue` | `interject` | Whether messages submitted while the Agent is busy interject at the next step or queue for the next turn |

- When the host exposes the subagent model-selection settings row, the overlay also shows `subagent model selection` (`off` / `on`, default `off`), backed by the host settings namespace. Turning it on writes `enabled: true`; when `allowedModels` is empty, the switch fills it with every currently advertised provider/model route before saving. Turning it off writes `enabled: false` while keeping saved routes. This switch controls whether the model may choose another route through the `subagent` tool; user model/effort switching inside a subagent session through `/model` and `/effort` is independent. A failed save shows the warning notice and keeps the previous value.
- The overlay has a search box at the top for filtering by setting name or description; `↑` / `↓` select settings; `←` / `→` directly cycle/switch the value of that setting (`steps view` cycles `after turn → always fold → always show → after turn`); `Esc` closes.
- The name column on the right shows the current value of each setting aligned; the bottom hint area explains the focused setting's meaning, each option's meaning, and key bindings; when a short terminal has too few lines, key hints and the list are prioritized, and explanation text is truncated with `…`.
- Keyboard shortcuts linked to settings:
  - `Ctrl+T` toggles thinking body and immediately writes `thinking view`;
  - `Ctrl+O` toggles tool body and immediately writes `tools view`;
  - `Ctrl+E` only toggles the step group of the most recent ended turn, temporary state, not written to `steps view`;
  - Per-item overrides produced by clicking a step/thinking/tool header are also temporary state, cleared when the corresponding global setting is changed or the session is switched.
- On write failure a warning notice (`Could not save the setting: ...`) is displayed without blocking the session; the currently loaded settings continue to apply in this process.
- After changing a setting the transcript immediately reflows under the new setting (expanded/collapsed state and per-item overrides handled per the rules above); resize only reflows without clearing temporary state.

---
