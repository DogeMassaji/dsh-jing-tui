# dsh-jing-tui Feature Catalog

[← Back to index](README.md)

> Compiled: 2026-12-16; Updated: 2026-12-22
>
> Note: This document is the project overview and current behavior baseline, describing implemented, user-visible features and behavior details, with an architecture and maintenance summary; it does not record phased implementation plans or historical defects, nor does it list capabilities that are not yet implemented or merely planned. Visual style guidelines are documented separately in [`Visual Style Guide`](../visual-style-guide/README.md).

dsh-jing-tui is a full-screen terminal frontend for DSH. It brings DSH Agent conversations, streaming output, thinking, tool execution, human confirmation, background work, sessions and workspaces, models and Providers, accounts, Agent presets, permissions, and preference settings together in one terminal interface. It connects only to the DSH backend: models, sessions, credentials, and workspace data all come from the DSH profile and are shared with DSH Web and other DSH clients; it does not create its own login, model routing, or credential storage.

## Feature Overview

| Capability Area | Main Contents |
|---|---|
| Runtime and integration | Ships the `jing-tui` launcher (equivalent to `dsh --profile dsh-jing-tui`); starts as a DSH bundle in a dedicated profile; fullscreen alternate screen; startup health checks; terminal restoration; startup banner |
| Conversation viewing | Turn dividers, user/assistant messages, thinking blocks, tool cards, PTC child calls, turn footer, notice, Markdown, code highlighting, diff, inline images |
| Todos and deliverables | Per-turn Todo checklist blocks persist for every turn that called `todo/write` (updated in place at the current turn's footer, expanded by default, click a block's title to collapse it, `Ctrl+L` collapses/expands all); after a turn ends, Present file delivery blocks (placed before Todo, title includes a copy hint, click the whole row to copy the full path) |
| Reading controls | Three-mode step visibility, `Ctrl+E`, `Ctrl+L`, `Ctrl+T`, `Ctrl+O`, mouse-click folding, scroll following, Jump to latest, scrollbar, copy buttons |
| Input | Multi-line editing, IME, history, clipboard paste, `/` command and skill completion, `@` file completion, argument placeholder hints |
| Images | Clipboard image attachments (up to 4), attachment bar management, Kitty thumbnails and inline display, submitted with the message, model capability validation, temporary-file fallback |
| Running submissions | `interject` / `queue`, pending status bar, `Ctrl+Z` undo |
| Human confirmation | Approval modal, multi-question modal (single-select/multi-select/custom answer) |
| Sessions | Session created on startup, `/new`, `/resume` recent sessions, naming, automatic empty-session reclamation, background parking and switching |
| Session browsing and branching | `/tree` session tree jump, `/fork` and double `Esc` to fork a new session from a user/assistant message |
| Background view | `/bg` workspace / jobs / subagents / team tabs, workspace tree management, entering subagents, stopping jobs and subagents, history and status dots |
| Models and Providers | `/model`, `/effort`, `/provider` manage route/API key/custom endpoint/model discovery; `/login`, `/logout` account sign-in and sign-out |
| Presets and permissions | Built-in Standard / PTC / Minimal / Creator presets and user-defined presets; permission preset switching and global default |
| Settings and defaults | `/settings`, global defaults, persisted file, startup status bar and two-line dock status |
| Terminal compatibility | 80×24 and 120×40 supported; wide characters/CJK/emoji handled by display width; truecolor and 256 colors; color/character safety sanitization; incremental updates for long sessions |

---

