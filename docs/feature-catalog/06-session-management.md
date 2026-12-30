# 6. Session Management

[← Back to index](README.md)

## 6.1 Session Lifecycle and Switching

- At any time the UI is bound to only one current session; switching sessions shows no loading indicator or progress bar and does not clear the whole screen; the old view is retained until the new session finishes loading.
- If switching fails, the original session and input contents are retained, and an error notice is displayed.
- After a successful switch:
  - updates the status bar, working directory, git branch, workspace registration, skill catalog, and `@` completion scope;
  - clears temporary UI state (overlays, pending images, per-item expansion overrides in the transcript, temporary step expansion and Todo checklist collapse state, local notices, etc.);
  - the new session's cwd becomes the new workspace context.
- Background parking:
  - When switching away from a session that still has a running turn, an unclosed turn, queued messages, a running background job, or a running/indeterminate subagent, that session stays in the background and continues working without interrupting its turn;
  - Switching back to a background session resumes directly without re-reading history or reloading;
  - An idle session is released when switched away; on exit all sessions are released and their subagents are terminated/drained first; cleanup failures are only logged as diagnostics and do not block switching or exit.
- `/new` immediately creates the next session and parks or releases the old session according to the rules above; the new session inherits the current session's cwd (after resuming from another workspace, `/new` stays in that workspace) and uses the current global defaults (preset, permissions, and DSH global default model). If the old session has no background work, its subagents are drained before release.
- Entering/exiting subagents reuses the same session-switch transaction and interaction ownership: the parent session stays parked while it has running subagents or work, pending approval/question is handled by the normal switch rules and is not carried into the subagent UI; after a normal session switch (including `/new`, `/resume`, `/fork`, opening a session from `/bg` workspace) succeeds, the subagent return chain is cleared; a failed entry retains the original session, chain, and draft.
- The source of a new session's cwd depends on the entry point: startup uses the configured/startup cwd, `/new` inherits the current session's cwd, `/bg`'s `Ctrl+N` uses the explicitly selected workspace, fork inherits the branch point/parent session context, and `/resume` uses the context recorded for the session; it never unexpectedly falls back to TUI defaults or process cwd.
- `/resume` and `/fork` switches go through the same commit/failure rollback path; the old session switched away from is parked or released by the same rules.
- Automatic empty-session reclamation:
  - A session created by this process and released when replaced or on exit is automatically deleted if it is still "zero turns, no user/assistant messages, no title, containing only automatic initialization events such as permissions/preset/model, no subagents or extra files, and not locked";
  - After successful deletion, its membership registration is removed from the workspace registry as well, preventing ghost entries in the workspace;
  - Sessions that are named, have messages, have turns, have subagents, have additional files in the directory, have a write lock held, or cannot be confirmed are retained; reclamation failures are only logged and do not block exit or switching.

## 6.2 `/resume`

- `/resume` opens the `Resume session` overlay listing sessions **successfully visited** by this TUI rather than all historical sessions; visit history is persisted in the defaults file (recorded by most recent visit, used only for membership and the 20-entry limit), survives restarts, and holds at most 20 entries (including the current session). In command completion, `/resume`'s command description includes the ` · tab/shift+tab switch` shortcut hint.
- Display order is fixed and does not change with visit time or switching: workspaces are sorted by display name ascending (case-insensitive; ties by cwd path), and within the same workspace by creation time descending (new→old; ties by id). `tab` / `shift+tab` quick switching reuses the same order.
- The list structure matches the workspace session rows in `/bg`:
  - Grouped by workspace: the workspace parent row shows the workspace name (registered title preferred, otherwise the last path segment) and the path shortened to `~`; it is only a group header, cannot be selected by the cursor, and does not respond to any row action;
  - The current session keeps the `[current]` marker but is not pinned to the top; the selected row uses the accent color bold across the whole row (status dots keep their semantic color), and unselected rows use dim/status colors;
  - Session rows show a static status dot (green = unread result after normal background completion, yellow = running, red = unread result after abnormal background end, empty = read, unobserved, or the current session's own settled turn), title (missing → `(untitled)`), current marker, and right-aligned relative activity time; unread markers are only created by settlement while not current, are cleared by switching to that session, and opening an old session never marks it from its log's last outcome;
  - Activity time takes the most recent available value from "latest observed session event time > persisted session log modification time > creation time"; sessions observed by the current process update with live status;
  - Archived sessions (workspace registry `archivedSessionIds`) do not appear in the list or quick switching, except the current session; archiving does not clear visit history, and unarchiving restores display.
- Controls:
  - `↑` / `↓` and `PgUp` / `PgDn` move between session rows, skipping workspace headers;
  - `Enter`: switch to a non-current session; when the current session is selected, it is equivalent to `Esc` and closes directly;
  - `Ctrl+D`: removes the currently selected item from the history list, immediately re-sorts the list, and moves the cursor to an adjacent item; the current session is protected, and pressing `Ctrl+D` on it only shows `The current session stays in the list.`; it only affects the list, does not delete the session itself or its log, and entering that session again records it in history again;
  - `Ctrl+X`: clears all history entries except the current session, with no confirmation needed; the current session is always retained;
  - `Esc`: closes the overlay.
- When opening, data is requested only for the recorded history and the current session; after loading succeeds, session ids that no longer exist are removed from history; on load failure the original history is retained and an error message plus `Could not load sessions: {reason}` is displayed.
- History writes use atomic replacement, and failures do not block switching or exit; results of clearing/deleting persist across restarts.
- Quick switching: when the input box is empty, no overlay is open, and there are no pending images (and the editor is focused, with no switch in progress), `tab` switches to the next session in the fixed order and `shift+tab` to the previous one, skipping the current session and wrapping around at the ends; it goes through the same switch transaction as `/resume` selection, and on failure keeps the current session and input; with no other sessions or list unavailable, it silently does not switch. `tab` with non-empty input still keeps completion, and `shift+tab` with pending images still enters the attachment bar.

## 6.3 New, Rename, and Quit

- `/new`: creates and switches to a new session, see §6.1.
- `/rename <title>`:
  - Validates the title: trims leading/trailing whitespace; cannot be empty, cannot contain control characters, and must not exceed 400 UTF-8 bytes;
  - Renames the current session via the DSH session title service, immediately updating the status bar, `/resume` title cache, and subsequent lists;
  - On success shows `Session renamed to “{title}”.`; on validation failure, title service unavailable, or DSH rejection, shows the corresponding notice and does not modify the session.
- `Ctrl+Q` (root session, main UI with no overlay and no switch/exit in progress):
  - If the current session is idle and not new, exits the current session: removes its id from the persisted `/resume` history, switches to the next still-visible earlier visited session in history order (skipping the current session, archived entries, and missing sessions), or creates a new session in the current workspace when no visible target remains; the old idle session is released according to the switch rules, and on failure the original session and history are retained with the existing switch error notice;
  - Only the `/resume` history entry is removed; the session log and workspace data are kept, matching the boundary of removing an entry with `d` in `/resume`;
  - If the current session still has unfinished work (running/cancelling/compacting agent, unclosed turn, queued messages, running background job or subagent), refuses without switching, releasing, or changing history, and shows `Cannot exit the current session while it is still working.`;
  - If the current session is new/blank (no user/assistant content or turns yet), refuses without switching, releasing, or changing history, and shows `Cannot exit a new session.`;
  - While a modal is open or a session switch/exit is in progress, `Ctrl+Q` is inert; inside an entered subagent, `Ctrl+Q` still returns to the direct parent agent and never triggers exit-session or rewrites `/resume` history.
- `/quit` or an exit action while idle: saves history, closes overlays, releases sessions and the terminal, and exits with code 0.

## 6.4 Empty-Session Pruning Script

The repository includes the maintenance script `npm run prune` for cleaning up historical empty sessions left by older versions:

- Dry-run by default, listing candidates only without deleting; only `--yes` actually deletes.
- `--cwd <path>` specifies the workspace (defaults to the current directory); `--all` scans all workspaces.
- Sessions that are named, have messages or turns, contain subagents, have extra files in the directory, have a write lock held, have a path outside the root directory, or cannot be confirmed are skipped.
- The script is provided only with the repository and is not published with the npm package.

---

