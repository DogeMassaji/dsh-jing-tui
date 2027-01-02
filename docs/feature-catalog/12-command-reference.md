# 12. Command Reference

[← Back to index](README.md)

Local commands are case-insensitive for `/`, and the command name and arguments are separated by whitespace.

| Command | Arguments | Behavior |
|---|---|---|
| `/new` | none | Immediately creates and switches to a new session; old session parks or is released as needed; new session uses global defaults |
| `/resume` | none | Opens the visit-history session list (up to 20 entries, grouped by workspace in fixed order, can delete single entries/clear history) |
| `/model` | none | Two-step selection of model and reasoning effort; applies and saves the DSH global default model |
| `/effort` | none | Only switches the current model's reasoning effort and saves it as global default |
| `/provider` | none | Opens Provider management (list, add, edit, delete, choose model, account actions) |
| `/login` | none | Opens the account sign-in flow selector |
| `/logout` | none | Opens the account sign-out selector |
| `/permission` | `[preset]` | Without arguments opens the permission preset list; with an argument switches the current session permission directly |
| `/preset` | `[id]` | Without arguments opens the Agent preset list; with an argument switches the current session preset directly (before the first turn) |
| `/settings` | none | Opens the four preference settings plus the optional host `subagent model selection` switch |
| `/bg` | none | Opens the background view, landing on the `workspace` tab |
| `/tree` | none | Opens a snapshot of the current session tree; steps can be expanded and transcript entries jumped to |
| `/fork` | none | Opens the branch selection list to fork a child session from a user/assistant message (also via double `Esc`) |
| `/jobs` | none | Opens the background view's `jobs` tab |
| `/team` | none | Opens the background view's `team` tab |
| `/subagents` | none | Opens the background view's `subagents` tab |
| `/parent` | none | Returns from an entered subagent to its direct parent agent; in the root session shows a hint without switching |
| `/rename` | `<new title>` | Renames the current session; validates non-empty, no control characters, UTF-8 ≤ 400 bytes |
| `/compact` | Defined by DSH commands | Compacts the current session via the DSH command service; on success shown as a `Session compacted.` notice |
| `/help` | none | Opens a scrollable keyboard shortcut help overlay listing all keyboard shortcuts by scenario section |
| `/quit` | none | Releases resources and exits the TUI |
| Other registered commands | Defined by DSH | Passed to the DSH command service for execution; supports their argument placeholder hints |
| Unmatched `/xxx` lines | — | Not intercepted as commands; sent to the Agent as normal user messages (used for invoking skills, etc.) |

---
