# 7. Session Tree and Branching

[← Back to index](README.md)

## 7.1 `/tree` Session Tree

- `/tree` opens the `Session tree` overlay, showing a snapshot of the current session at the moment it is opened; after opening, the overlay does not refresh live with streaming; run `/tree` again to see the latest content.
- The tree is organized by turn and by default shows only user input and visible assistant body text:
  - The first user message in each turn is the parent row (with `▸` / `▾` collapse marker), and subsequent user messages are leaf rows;
  - Each assistant body text is one top-level row; assistant entries without visible body generate no row;
  - A turn without user messages that has steps or notices generates a dim synthetic `turn N` parent row;
  - Notices not belonging to any turn are displayed as top-level dim rows;
  - Turn footer summaries and PTC child calls do not enter the tree; image-only user rows display `[image]`.
- Expanded child rows (indented one level, dim) list that turn's `thinking`, tool names (with summary text), and `notice` in event order; labels and body text are laid out in fixed columns, with label column width adaptive to the label widths of all visible rows (including CJK width); overlong labels are truncated and padded, and body text starts at the same column on every row; the selected row uses accent-color bold across the whole row (status dots keep semantic colors), and unselected rows retain dim hierarchy.
- Controls:
  - `↑` / `↓` and `PgUp` / `PgDn` move and page;
  - `→`: expands a collapsed user row; on an already expanded parent row enters the first child row; no action on leaves;
  - `←`: collapses an expanded row; on a child row returns to the parent user row; no action on leaves;
  - `Enter`: closes the overlay and jumps to the corresponding entry in the transcript. If the target is collapsed by a step group, tool body, or thinking body, the corresponding turn/entry is temporarily expanded first before scrolling to the target's first line (keeping 1 line of context); jumping only changes temporary view state and does not write `stepsView` / `toolsView` / `thinkingView` settings;
  - `Esc` / `Ctrl+C`: closes.
- The initial cursor rests on the most recent turn's user parent row (or the last row if none); when exceeding the window a `(current/total)` indicator is shown; an empty session displays `No messages in this session.`.
- When the target entry is no longer in the transcript, it shows `That entry is no longer in the transcript.` without crashing.
- The tree uses pure keyboard navigation and per-turn expansion; after closing the overlay, run `/tree` again to refresh the snapshot.

## 7.2 `/fork` and Double `Esc`: Fork a New Session from History

- `/fork`, as well as pressing `Esc` twice within 400 ms while the editor is focused, input is empty, no pending images exist, no pending interject/queued messages exist, no overlay is open, and the session is idle, both open the same flat `Branch session` list overlay.
- The list contains only the current session's user input and visible assistant body text (excluding thinking, tools, notices, and turn footer, with no turn grouping or folding):
  - Each row shows a `user` / `assistant` label and a first-line summary; image-only user messages display `[image]`;
  - An empty session or one with no branchable messages shows `No user or assistant messages to branch from.`.
- Pressing `Enter` on a selected row:
  - **User message selected**: creates a child session with the branch point before that message (the child session does not include this user message); after switching to the child session, the full text of this user message is filled back into the input box with the cursor at the end, but it is not sent automatically; image attachments are not restored with the fill-back;
  - **Assistant body selected**: creates a child session with that assistant message as the inclusive branch point (the child session includes this assistant message); after switching there, the input box remains empty;
  - If the selected message is the session's first user message (no events before it), a child session with empty history is created and then the text is filled back.
- The child session inherits history up to the branch point, the working directory, Agent preset, and permission events; the parent session is kept intact and is not truncated or deleted, and can still be opened later from `/resume` or `/bg`.
- Before switching to the child session, it attempts to automatically name it `Fork: <parent session title>`; when the parent title is missing, the first line of the first user message is used as the source; if the title already has a `Fork:` prefix it is not stacked again; naming failure does not block branching.
- Protection conditions:
  - While the current session is running or still has pending interject/queued messages, `/fork` does not open the list and displays `Finish or interrupt the current turn before branching.`;
  - Pressing `Esc` in the main UI while pending interject/queued messages exist cancels the newest pending message first (FILO; repeat until all are cleared) without showing the busy hint or starting the double-`Esc` branch gesture; only after pending messages are cleared does `Esc` interrupt a running turn or enter the double-`Esc` branch flow;
  - When the input box has unsent text or pending images, double `Esc` does not open the list and does not overwrite the input contents;
  - Pressing `Enter` again while branch creation is in progress does not create another branch;
  - When a row has no usable branch point or the branch point is invalid, the hint line shows `This row has no branch point.` and the overlay stays open.
- Only after successful creation is the overlay closed and the status bar, title, and cwd refreshed; on failure the current session and overlay are kept, showing `Could not create branch: {reason}`.
- The branch relationship is recorded only as session origin; the parent branch can still be opened from `/resume` or `/bg`; child session titles carry the `Fork:` prefix by default for easier recognition in lists.
- Closing the overlay: `Esc` / `Ctrl+C`; `↑` / `↓` and `PgUp` / `PgDn` move.

---
