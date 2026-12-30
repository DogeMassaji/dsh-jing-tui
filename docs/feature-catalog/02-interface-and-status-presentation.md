# 2. Interface Structure and Status Presentation

[← Back to index](README.md)

## 2.1 Overall Layout

The screen is divided into upper and lower regions:

- **transcript**: occupies all remaining height, is scrollable, and supports following the bottom, a scrollbar, mouse and click interactions.
- **dock**: fixed at the bottom with natural content height.

The dock switches between two forms:

1. **Normal input form** (from bottom to top):
   - Two-line status bar
   - Input box
   - Pending image attachment bar (shown when images are present)
   - Status/shortcut hint line (`Working…`, `DSH starting…`, `DSH failed to start`, `Interrupted`, or idle/exit-confirmation shortcuts)
   - `↓ Jump to latest · ctrl+end` badge overlaid on the bottom line of the transcript when not following the bottom
2. **Modal form**: when any overlay is open, the status hint line, attachment bar, input box, and status bar all yield to the overlay, leaving only the overlay content in the dock; the transcript remains visible above. Exception: the `/bg` overlay can be toggled to fullscreen with `Ctrl+Z`, which hides the transcript/editor/status bar and uses the whole terminal (see `08-background-view.md` §8.1 and `04-modal-style.md` §4.2).

## 2.2 Unified Overlay Form and Behavior

- All lists, selectors, forms, approvals, and questions open inside the dock in the same style, without centered dialogs: full-width `─` separator lines, bold titles, blank lines, body text, and hint bars; no outer border or background color.
- Only one overlay is shown at a time, stacked internally by priority: normal selection/form < question < approval; after the current overlay closes, the next waiting overlay appears.
- Overlay height is at most about half the screen (minimum 10 lines on short terminals; exception: `/bg` fullscreen mode uses the full terminal height); lists window and scroll according to available lines, displaying a `(current/total)` page indicator when the window is clipped.
- Common keyboard controls: `↑`/`↓` move (wrapping at ends or stopping at boundaries depending on the widget), `PgUp`/`PgDn` page, `Enter` confirm, `Esc` cancel, `Ctrl+C` cancel, and `Tab` does not enter characters in searchable lists.
- Typing directly in a searchable list filters by name/description and shows a no-match message; single-line entries occupy one line, and the focused entry's description is shown in the bottom hint area without taking an extra line.
- Selectable options mark the "currently effective value" with `[current]` and the "global default" with `(default)`; `·` is used only as a separator. In lists that support "set as default", `Shift+Enter` sets the current item as the default without switching the current value.
- Non-selectable options remain visible and the cursor can rest on them to view the reason, but `Enter` will not confirm them.
- Destructive-action confirmation dialogs in the background view place the cursor on `Cancel` by default to prevent accidental operations.

## 2.3 Status Hint Line (Above Input Box)

The same line changes with state:

| State | Status Label | Shortcut Hints (immediately right of the label separated by ` · `, or at leftmost when no label) |
|---|---|---|
| Startup check in progress (including retry) | yellow `DSH starting…` | — |
| Startup failed | yellow `DSH failed to start` | — |
| Startup ready (about 2 seconds) | green `DSH started.` | — |
| Idle | no label or subagent `↳ <path>` | `ctrl+c clear · ctrl+d quit` (for subagents: `ctrl+q parent · /parent`) |
| Session running | spinner + green `Working…` | `esc interrupt` (for subagents combined as `ctrl+q parent · /parent · esc interrupt`) |
| Compacting context | spinner + accent-color `Compacting context…` | same as running; `esc` cancels compaction |
| Previous turn ended abnormally | yellow `Interrupted` | idle shortcut hints (for subagents: `ctrl+q parent · /parent`) |
| Exit confirmation in progress | left label unchanged | replaced with a/b hint, waiting for the same key to be pressed again within 2 seconds |

- `transient` (`DSH starting…` / `DSH started.` / `DSH failed to start`) hides shortcut hints by default; if exit confirmation has already been entered at that time, the confirmation text is still shown immediately to the right of the hint.
- Shortcut hints are no longer right-aligned: when a status label is present they follow immediately to its right separated by ` · `; when no status label is present they start at the beginning of the line; narrow screens still prioritize shortcut hints (at most about 55% of the width) and truncate the left label, padding trailing spaces to the dock width.
- The spinner animation refreshes at about 80 ms per frame only when there is actually a running tool, streaming thinking, or a busy state; there is no animation repaint when idle.
- `Interrupted` is retained until the next turn starts or a compaction ends.
- Exit confirmation: with text in the main UI, `ctrl+c` only clears the text (does not interrupt the agent or exit); with no text but images present, it only clears the images; only when there is no text or images does it enter exit evaluation. `ctrl+d` is the force-exit key. For both keys, when input exists (text or pending images) or there is a "working agent" (current main agent running/cancelling/compacting, a running subagent in the current session, or other running top-level sessions in the unified session status manager; unread green/red dots do not count as running, and background jobs are excluded), the first press does not exit, and the right side shows `input present · press {key} again to quit` / `agent working · press {key} again to quit` / `input present · agent working · press {key} again to quit`; pressing the same key again within 2 seconds exits, while timing out or pressing another key (including the other confirmation key) cancels the confirmation state. When idle with no input and no working agent, it exits immediately.

## 2.4 Two-Line Status Bar

The status bar is fixed below the input box, with each line aligned at both ends:

```text
<workspace name> · <session name> · <git branch>                <permission preset> · <preset>
sessions(...) · subagents(...) · jobs(...)          <model> · <effort> · ctx <percentage>% (<used>/<window>) · <rate> tok/s
```

**Line 1**

- Left:
  - **Workspace name**: prefers the title from the DSH workspace registry; without a title, uses the last path segment of the current directory; empty values display `--`; no `~` path prefix is shown; rendered in the theme's blue accent color.
  - **Session name**: current session title, or `--` when there is no title.
  - **git branch**: looks upward from the current session's working directory to find a repository, supporting normal repositories, `gitdir:` worktrees/submodules, and detached HEAD (shown as a 7-character short hash); displays `--` when not a repository or unreadable.
- Right:
  - **Permission preset**: name of the permission preset in effect for the current session; `danger-full-access` is highlighted in the warning color.
  - **preset**: id of the Agent preset assembled for the current session, `--` when empty.
- Narrow-screen truncation order: the left column first shortens the workspace name from the beginning (keeping the final path segment), then removes the workspace, shortens the session name, and shortens and removes the branch in that order; the right column keeps permission and preset until the final alignment fallback truncation (at most 55% width).

**Line 2**

- On the left are three status count groups, showing only non-zero categories, formatted like `sessions(●:1|●:2) · jobs(●:1)`:
  - Color dots follow green, yellow, red order, followed by a colon and count, e.g. `●:1`;
  - `sessions`: effective status dots for top-level sessions observed by this process other than the current session: green = unread result after normal background completion, yellow = running, red = unread result after abnormal background end, empty = read, unobserved, or the current session's own settled turn; unread markers are only created by settlement while not current, are cleared by switching to that session, and opening an old session never marks it from its log's last outcome; sessions that already belong to a subagent of the current session are not counted again;
  - `subagents`: descendant subagents of the current session; retains completed (green) / failed (red) results observed by this process, running is yellow; cold subagents after restart are not shown;
  - `jobs`: background jobs visible to the current session in the current process's background job registry; completed green, running / stopping yellow, failed / killed red; ordinary foreground bash calls are not counted; after process restart or session release the registry is empty, and history remains only in `/bg`;
  - Unknown states are ignored; when a group has no known counts or the service is missing the whole group is hidden; all yellow status dots are static and do not blink.
- Right: `<model> · <effort> · ctx <percentage>% (<used>/<window>) · <rate> tok/s`:
  - The model is the current session's actual model; if the model was switched while running and will take effect on the next request, a yellow `next request` marker follows the model and disappears automatically when the next request starts;
  - effort shows the currently effective value (a session-fixed value, or a model default shown for display only);
  - Context usage: in the form `ctx 12% (123k/1m)`, with percentage rounded to an integer and token count displayed in compact formats such as `999` / `1.2k` / `49k` / `1M`; displays `ctx --` when data is insufficient;
  - Output rate: estimated in real time from the last 2-second window while streaming, formatted like `42 tok/s`; while the current session itself is between streams (for example waiting on a delegated task), the bar shows the live rate of running descendant subagents (active streams summed, or the most recently streamed running descendant's last valid rate between its streams), so background subagent work is not masked by the parent session's last short step; otherwise once a rate is produced within the same session, the last valid value is retained (pause and turn changes do not clear it), and it resets to `-- tok/s` after switching or re-entering a session.
  - Missing fields display `--`.
- Narrow-screen truncation order: first discard entire left groups in `jobs → subagents → sessions` order, then remove the right-side `rate`, `effort`, and `ctx` in that order, and only finally truncate the model field; `next request` is handled together with the model.

## 2.5 Notifications and Error Feedback

- Notices in the session stream are uniformly displayed as lines: info level uses a dim `·`, warnings and errors use a colored `!`, and error body text uses the error color; long text wraps to width.
- Locally generated hints (command failures, workspace registration failures, copy feedback, diagnostic information, etc.) are inserted near the event that produced them, are not written to the session log, and do not reappear on the next restore.
- Notices from session events (e.g., turn failure reasons, compaction success, orphaned tool results, unparseable events, assistant producing no visible message, etc.) are restored along with session history.
- On submission failure the input box text is restored without losing the draft; the failure reason is reported as a notice rather than exiting or interrupting the session.
- Success/failure of the copy button uses a non-blocking centered overlay badge `Copied` / `Copy failed` (on the bottom line of the transcript; separated by a blank line above when the jump-to-latest badge is shown while not at the bottom), covering only the badge's own columns without occupying a session line and without changing focus.

---

