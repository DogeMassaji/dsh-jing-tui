# dsh-jing-tui Feature Catalog

[中文](zh-CN/README.md)

This directory is the dsh-jing-tui feature baseline documentation, split into topic-based files. The table below indexes each file and summarizes its contents; see the [Visual Style Guide](../visual-style-guide/README.md) for visual styles.

| Section | File | Summary |
|---|---|---|
| Overview and Feature Overview | [00-overview.md](./00-overview.md) | Explains the document scope and project positioning, and summarizes each capability area in a table. |
| 1. Runtime Modes and Startup | [01-runtime-and-startup.md](./01-runtime-and-startup.md) | Covers bundle integration, startup and failure flow, the initial session, startup banner, and terminal presentation basics. |
| 2. Interface Structure and Status Presentation | [02-interface-and-status-presentation.md](./02-interface-and-status-presentation.md) | Describes the transcript and dock layout, unified overlay form, status hint line, two-line status bar, and notification feedback. |
| 3. Transcript | [03-transcript.md](./03-transcript.md) | Covers turn dividers, messages and thinking blocks, tool cards, step folding, copy and scroll/jump controls, Markdown/images, and Todo/Present blocks. |
| 4. Input, Completion, and Attachments | [04-input-completion-and-attachments.md](./04-input-completion-and-attachments.md) | Describes multi-line editing and submission, `/` command and skill completion, `@` file completion, clipboard image attachments, and interject/queue submissions. |
| 5. Approval and Questions | [05-approval-and-questions.md](./05-approval-and-questions.md) | Describes approval and multi-question modals, including their display, key controls, and result handling. |
| 6. Session Management | [06-session-management.md](./06-session-management.md) | Covers session lifecycle and switching/parking, `/resume` history, new/rename/quit, and the empty-session pruning script. |
| 7. Session Tree and Branching | [07-session-tree-and-branching.md](./07-session-tree-and-branching.md) | Covers `/tree` session-tree browsing and jumping, plus `/fork` and double-`Esc` branching rules. |
| 8. Background View (`/bg`, `/jobs`, `/team`, `/subagents`) | [08-background-view.md](./08-background-view.md) | Describes the shared `/bg` structure and the workspace, jobs, subagents, and team tabs with their degradation behavior. |
| 9. Models, Providers, and Accounts | [09-models-providers-and-accounts.md](./09-models-providers-and-accounts.md) | Covers model and reasoning-effort selection, Provider management/add/edit, and account sign-in/sign-out. |
| 10. Agent Presets and Permissions | [10-agent-presets-and-permissions.md](./10-agent-presets-and-permissions.md) | Describes built-in and custom Agent presets, permission preset switching, and global default persistence. |
| 11. Settings (`/settings`) | [11-settings.md](./11-settings.md) | Lists the four preference settings plus the host subagent model-selection switch, key interactions, persistence, and immediate reflow behavior. |
| 12. Command Reference | [12-command-reference.md](./12-command-reference.md) | Summarizes the arguments and behavior of all local and remote commands in a table. |
| 13. Keyboard and Mouse Operations | [13-keyboard-and-mouse.md](./13-keyboard-and-mouse.md) | Summarizes global/editor shortcuts, common overlay keys, and mouse interactions. |
| 14. Compatibility, Robustness, and Maintenance | [14-compatibility-and-maintenance.md](./14-compatibility-and-maintenance.md) | Covers runtime environment, installation isolation, persistence, capability degradation, image/copy behavior, text safety, and maintenance verification. |
| 15. Architecture and Maintenance Summary | [15-architecture-and-maintenance-summary.md](./15-architecture-and-maintenance-summary.md) | Outlines layering and dependency direction, key ownership, verification entry points, and upgrade compatibility. |
